import type { BookingRequest, Slot } from '../../model/planning'
import type { LocalDate } from '../../model/time'
import { addDays, HOUR_MS, localParts, localToMs, MINUTE_MS, toMs } from '../../time/zoned'
import type { WeekCalendar } from './calendar'
import type { Catalog } from './catalog'
import type { ExistingBookings } from './existing'
import type { LimitBook, LimitExtra } from './limits'
import type { Interval, Placement, Reservation, Times } from './types'

/**
 * A terv foglaltsága (refaktor-terv 4.8): az elhelyezések és a lefoglalások, a motorpróba-igazítás (SZB-05), a
 * foglaltsági index (ki mikor foglalt a tervben), a közös briefing csapatok (KBR-01), a standby párok (SZB-15, HJ-072),
 * a feladatsorrend (ELS-05) és a jelöltek gyorsítótárának változásverziói (H04). Minden változás után az indexet és a
 * limitnaplókat (`LimitBook`) újraépíti.
 */
export class Occupancy {
  readonly #calendar: WeekCalendar
  readonly #catalog: Catalog
  readonly #existing: ExistingBookings
  readonly #limits: LimitBook
  #placements: Placement[] = []
  /**
   * Lefoglalt, de még el nem helyezett idők: ütközésként számítanak. A vállalt figyelmeztetéses döntés (`counted`)
   * valódi repülés, a gép keretébe (HJ-005) és a limitekbe (HJ-012) is beszámít, kivéve az általa vállalt limiteket
   * (`exemptLimits`; `all`: a vállalt limitek nélküli, régebbi döntés, egyik limitben sem). A fix időpontok
   * ideiglenes lefoglalása csak ütközés.
   */
  #reserved: Reservation[] = []
  #occupancy = new Map<string, Interval[]>()
  /** Közös briefing csapatok (KBR-01): igény → csapat, és a csapat tagjainak FlightLogger-foglalásai. */
  #teamOf: ReadonlyMap<string, string> = new Map()
  #teamBookings: ReadonlyMap<string, ReadonlySet<string>> = new Map()
  /**
   * Standby elmélet (SZB-15, HJ-072): repülés → a vele szándékosan egy időbe tett elméletek hivatkozásai, amelyek a
   * repülésnek nem ütközések. A tervezett standby elméleteké az elhelyezésekből (`#rebuild`), a FlightLoggerben már
   * rögzítetteké (foglalás-azonosító) a `setStandbyBookings`-ból.
   */
  #ownStandbyRefs = new Map<string, Set<string>>()
  #standbyBookings: ReadonlyMap<string, ReadonlySet<string>> = new Map()
  /** Feladatsorrend (ELS-05): igény → a növendék sora és benne a helye. */
  #sequenceOf: ReadonlyMap<string, { readonly members: readonly string[]; readonly index: number }> = new Map()
  #sequenceBooked: ReadonlyMap<string, { readonly startMs: number; readonly endMs: number }> = new Map()
  // A jelöltek gyorsítótárának változásverziói (H04): egy elhelyezés csak az azonos napra, gépre (teremre) vagy
  // növendékre eső jelölteket érinti; a limitek több napra nyúlnak, ezért azok verziója minden változásnál nő.
  readonly #versions = { date: new Map<string, number>(), place: new Map<string, number>(), student: new Map<string, number>() }
  #limitsVersion = 0

  constructor(calendar: WeekCalendar, catalog: Catalog, existing: ExistingBookings, limits: LimitBook) {
    this.#calendar = calendar
    this.#catalog = catalog
    this.#existing = existing
    this.#limits = limits
  }

  /** A foglaltsági index kulcsonként (`instr`, `stu:<id>`, `res:<id>`, `room:<id>`), a jelenlegi terv szerint. */
  get intervals(): ReadonlyMap<string, Interval[]> {
    return this.#occupancy
  }

  /** Napok, helyek (gép, terem) és növendékek változásverziói (H04). */
  get versions(): { readonly date: ReadonlyMap<string, number>; readonly place: ReadonlyMap<string, number>; readonly student: ReadonlyMap<string, number> } {
    return this.#versions
  }

  /** A limitek változásverziója: minden elhelyezés-változásnál nő. */
  get limitsVersion(): number {
    return this.#limitsVersion
  }

  /** A gép keretébe számító tervezett repülések forrása (4.7): az elhelyezések, utána a beszámított lefoglalások. */
  budgetFlights(): Placement[] {
    return [...this.#placements, ...this.#reserved.filter((r) => r.counted)]
  }

  /** Az igény közös briefing csapat tagja-e (KBR-01). */
  isTeamMember(requestId: string): boolean {
    return this.#teamOf.has(requestId)
  }

  /** A csapat tagjainak FlightLogger-foglalásai (KBR-01). */
  teamBookingsOf(team: string): ReadonlySet<string> | undefined {
    return this.#teamBookings.get(team)
  }

  /** A repülés tervezett standby elméleteinek hivatkozásai (HJ-071, HJ-072). */
  ownStandbyRefsOf(requestId: string): ReadonlySet<string> | undefined {
    return this.#ownStandbyRefs.get(requestId)
  }

  /** A repülés FlightLoggerben rögzített standby elméleteinek foglalásai (HJ-072). */
  standbyBookingsOf(requestId: string): ReadonlySet<string> | undefined {
    return this.#standbyBookings.get(requestId)
  }

  /** Az igény helye a növendék feladatsorában (ELS-05). */
  sequenceOf(requestId: string): { readonly members: readonly string[]; readonly index: number } | undefined {
    return this.#sequenceOf.get(requestId)
  }

  /**
   * A csapatok megadása a kiértékelések előtt. A csapat tagjai azonos időben kezdenek és végeznek,
   * ezért az oktató (és a gép a páron belül) egymás között nem ütközik; a tagok idejét a csapat
   * elrendezése adja, a motorpróba-igazítás nem mozdítja őket egyenként.
   */
  setTeams(teamOf: ReadonlyMap<string, string>, bookingsByTeam: ReadonlyMap<string, ReadonlySet<string>>): void {
    this.#teamOf = teamOf
    this.#teamBookings = bookingsByTeam
    this.#rebuild()
  }

  /** A FlightLoggerben már rögzített standby elméletek foglalásai repülésenként (HJ-072): a repülésnek nem ütközések. */
  setStandbyBookings(byFlight: ReadonlyMap<string, ReadonlySet<string>>): void {
    this.#standbyBookings = byFlight
  }

  /**
   * Feladatsorrend (ELS-05): növendékenként az automatikus feladatú igények sorban
   * (`lectureSequences`). A sorban későbbi igény nem kezdődhet a korábbi vége előtt. `booked`: a
   * FlightLoggerben már lefoglalt igények helye, ha a terv nem helyezi el őket.
   */
  setSequences(sequences: ReadonlyArray<readonly string[]>, booked: ReadonlyArray<{ readonly requestId: string; readonly slot: Slot }> = []): void {
    const position = new Map<string, { readonly members: readonly string[]; readonly index: number }>()
    for (const members of sequences) members.forEach((id, index) => position.set(id, { members, index }))
    this.#sequenceOf = position
    this.#sequenceBooked = new Map(booked.map((b) => [b.requestId, { startMs: toMs(b.slot.start), endMs: toMs(b.slot.end) }]))
  }

  /** Két igény sorrendje a feladatsorban (ELS-05): negatív, ha `a` a korábbi; `undefined`, ha nem egy sorban vannak. */
  sequenceOrder(a: string, b: string): number | undefined {
    const x = this.#sequenceOf.get(a)
    const y = this.#sequenceOf.get(b)
    return x && y && x.members === y.members ? x.index - y.index : undefined
  }

  /** A sorbeli társ ideje: a terv elhelyezése vagy lefoglalt ideje, különben a FlightLogger-foglalása. */
  sequenceTimes(requestId: string): { readonly startMs: number; readonly endMs: number } | undefined {
    return this.timesOf(requestId) ?? this.#reserved.find((p) => p.request.id === requestId)?.times ?? this.#sequenceBooked.get(requestId)
  }

  /** Az igény csapata, ha egy közös briefing csapat tagja. */
  teamOf(requestId: string): string | undefined {
    return this.#teamOf.get(requestId)
  }

  get placements(): readonly Placement[] {
    return this.#placements
  }

  /** Az utolsó változtatás után mely elhelyezések ideje bővült a motorpróba miatt (H01). */
  #grown: ReadonlySet<string> = new Set()
  get lastGrown(): ReadonlySet<string> {
    return this.#grown
  }

  place(p: Placement): void {
    this.#placements.push(p)
    this.#bump(p)
    this.#grown = this.#normalizeRunUps()
    this.#rebuild()
  }

  /** A (nem standby) elhelyezés kivétele. */
  unplace(requestId: string): void {
    for (const p of this.#placements) if (p.request.id === requestId && !p.standby) this.#bump(p)
    this.#placements = this.#placements.filter((p) => p.request.id !== requestId || p.standby)
    this.#grown = this.#normalizeRunUps()
    this.#rebuild()
  }

  /** Az elhelyezés jelenlegi ideje (a motorpróba-igazítással együtt). */
  timesOf(requestId: string, standby = false): Times | undefined {
    return this.#placements.find((p) => p.request.id === requestId && p.standby === standby)?.times
  }

  /**
   * A motorpróba a gép napi első repülésére kerül (SZB-05, A3). Minden elhelyezésnél és
   * kivételnél újraszámoljuk, így az ütközésvizsgálat mindig a valós kezdettel dolgozik.
   * Visszaadja azokat az elhelyezéseket, amelyek ideje ettől bővült (ezeket újra kell nézni).
   */
  #normalizeRunUps(): Set<string> {
    const grown = new Set<string>()
    let changed = false
    const next = this.#placements.map((p) => {
      const t = this.#runUpTimes(p.request, p.times, p.keep ?? 'flight', p.standby)
      if (t === p.times) return p
      changed = true
      if (t.startMs < p.times.startMs || t.endMs > p.times.endMs) grown.add(p.request.id)
      this.#bump(p)
      return { ...p, times: t }
    })
    if (changed) this.#placements = next
    return grown
  }

  #runUpTimes(request: BookingRequest, t: Times, keep: 'flight' | 'start', standby: boolean): Times {
    // A csapattag idejét a csapat elrendezése adja (a motorpróba az első egységnél benne van).
    if (standby || request.kind !== 'flight' || !t.resourceId || this.#teamOf.has(request.id)) return t
    const d = request.durations
    const runUp = this.#catalog.resource(t.resourceId).engineRunUpMinutes * MINUTE_MS
    if (keep === 'start') {
      const base = t.startMs + d.briefing * MINUTE_MS
      const fs = base + (this.isFirstFlightOfDay(t.resourceId, base, request.id) ? runUp : 0)
      if (fs === t.flightStartMs) return t
      const fe = fs + (t.flightEndMs - t.flightStartMs)
      return { ...t, flightStartMs: fs, flightEndMs: fe, endMs: fe + d.debriefing * MINUTE_MS }
    }
    const start = t.flightStartMs - d.briefing * MINUTE_MS - (this.isFirstFlightOfDay(t.resourceId, t.flightStartMs, request.id) ? runUp : 0)
    return start === t.startMs ? t : { ...t, startMs: start }
  }

  /** Egy leendő elhelyezés ideje a motorpróbával igazítva (kézi döntésnél, H12). */
  withRunUp(request: BookingRequest, t: Times, keep: 'flight' | 'start' = 'flight'): Times {
    return this.#runUpTimes(request, t, keep, false)
  }

  /**
   * A (nem standby) elhelyezés ideiglenesen nélküle: a foglaltság nélküle épül újra, lefut a `fn`, majd az elhelyezés
   * visszakerül, és a foglaltság újra épül (a kontextus `reevaluate`-je, H01). `undefined`, ha nincs ilyen elhelyezés.
   */
  withoutPlacement<T>(requestId: string, fn: (p: Placement) => T): T | undefined {
    const saved = this.#placements
    const p = saved.find((x) => x.request.id === requestId && !x.standby)
    if (!p) return undefined
    this.#placements = saved.filter((x) => x !== p)
    this.#rebuild()
    try {
      return fn(p)
    } finally {
      this.#placements = saved
      this.#rebuild()
    }
  }

  /**
   * Az időpont lefoglalása; a mohó elhelyezés ezt kerüli. A `counted` (vállalt döntés) lefoglalás a gép keretébe
   * (HJ-005) és a limitekbe (HJ-012) is beszámít, a többi csak ütközés. Az `acceptedLimits` szabályaiban a vállalt
   * repülés a vállaláskori tervvel együtt értendő, ezért ott nem számít; ha hiányzik (régebbi döntés), egyikben sem.
   */
  reserve(p: Placement, options: { readonly counted?: boolean; readonly acceptedLimits?: readonly string[] } = {}): void {
    this.#reserved.push({ ...p, counted: options.counted ?? false, exemptLimits: options.acceptedLimits ? new Set(options.acceptedLimits) : 'all' })
    this.#bump(p)
    this.#rebuild()
  }

  release(requestId: string): void {
    for (const p of this.#reserved) if (p.request.id === requestId) this.#bump(p)
    this.#reserved = this.#reserved.filter((p) => p.request.id !== requestId)
    this.#rebuild()
  }

  #rebuild(): void {
    this.#occupancy = new Map()
    this.#ownStandbyRefs = new Map()
    for (const p of this.#placements) {
      if (!p.standby || p.pairedRequestId === undefined) continue
      const refs = this.#ownStandbyRefs.get(p.pairedRequestId) ?? new Set<string>()
      refs.add(`${p.request.id}#standby`)
      this.#ownStandbyRefs.set(p.pairedRequestId, refs)
    }
    const add = (key: string, iv: Interval): void => {
      const list = this.#occupancy.get(key) ?? []
      list.push(iv)
      this.#occupancy.set(key, list)
    }
    const extras: LimitExtra[] = []
    // A limitekbe nem számít a fix időpontok ideiglenes lefoglalása és a vállalt limitek nélküli (régebbi) döntés.
    const uncountedIds = new Set(this.#reserved.filter((p) => !p.counted || p.exemptLimits === 'all').map((p) => p.request.id))
    for (const p of [...this.#placements, ...this.#reserved]) {
      const t = p.times
      if (t.classroomId) add(`room:${t.classroomId}`, { start: t.startMs, end: t.endMs, hard: true, ref: p.standby ? `${p.request.id}#standby` : p.request.id })
      if (p.standby) {
        // A standby elmélet a párosított repülés növendékén kívüli résztvevőket is leköti (H06).
        const paired = this.#placements.find((x) => !x.standby && x.request.id === p.pairedRequestId)
        for (const id of p.request.studentIds) {
          if (!paired?.request.studentIds.includes(id)) add(`stu:${id}`, { start: t.startMs, end: t.endMs, hard: true, ref: `${p.request.id}#standby` })
        }
        continue
      }
      const core = p.request.kind === 'flight' && t.resourceId && !this.#teamOf.has(p.request.id) ? t.flightStartMs - p.request.durations.briefing * MINUTE_MS : undefined
      const iv = { start: t.startMs, end: t.endMs, hard: true, ref: p.request.id, ...(core !== undefined && core > t.startMs ? { core } : {}) }
      add('instr', iv)
      for (const id of p.request.studentIds) add(`stu:${id}`, iv)
      if (t.resourceId) {
        const turnaround = this.#catalog.resource(t.resourceId).turnaroundMinutes * MINUTE_MS
        add(`res:${t.resourceId}`, { start: t.flightStartMs, end: t.flightEndMs + turnaround, hard: true, ref: p.request.id })
      }
      if (uncountedIds.has(p.request.id)) continue
      extras.push({ id: p.request.id, activity: this.#limits.activityOf(p.request, t), studentIds: p.request.studentIds })
    }
    this.#limits.rebuild(extras, this.#reserved)
  }

  #bump(p: Placement): void {
    const inc = (map: Map<string, number>, key: string): void => {
      map.set(key, (map.get(key) ?? 0) + 1)
    }
    inc(this.#versions.date, localParts(p.times.startMs, this.#calendar.tz).date)
    if (p.times.resourceId) inc(this.#versions.place, p.times.resourceId)
    if (p.times.classroomId) inc(this.#versions.place, p.times.classroomId)
    for (const id of p.request.studentIds) inc(this.#versions.student, id)
    this.#limitsVersion++
  }

  /** Az oktató foglalt ideje a napon órában (meglévő és tervezett foglalások). */
  instructorHoursOn(date: LocalDate): number {
    const dayStart = localToMs(date, 0, this.#calendar.tz)
    const dayEnd = localToMs(addDays(date, 1), 0, this.#calendar.tz)
    let total = 0
    // A közös briefing csapat tagjai ugyanazt az időt foglalják: egyszer számít (KBR-01).
    const teams = new Set<string>()
    for (const map of [this.#existing.intervals, this.#occupancy]) {
      for (const iv of map.get('instr') ?? []) {
        const team = map === this.#occupancy ? this.#teamOf.get(iv.ref) : undefined
        if (team !== undefined) {
          if (teams.has(team)) continue
          teams.add(team)
        }
        total += Math.max(0, Math.min(iv.end, dayEnd) - Math.max(iv.start, dayStart))
      }
    }
    return total / HOUR_MS
  }

  /**
   * Az oktató aznapi legközelebbi másik foglalása és a megadott idő közötti szünet percben
   * (meglévő és tervezett foglalások; átfedésnél 0). A 12 óránál hosszabb meglévő foglalás
   * (például szabadság) nem számít. `undefined`, ha aznap nincs más foglalása.
   */
  instructorGapMinutes(date: LocalDate, startMs: number, endMs: number, requestId: string): number | undefined {
    const dayStart = localToMs(date, 0, this.#calendar.tz)
    const dayEnd = localToMs(addDays(date, 1), 0, this.#calendar.tz)
    let gap: number | undefined
    for (const [map, skipLong] of [[this.#existing.intervals, true], [this.#occupancy, false]] as const) {
      for (const iv of map.get('instr') ?? []) {
        if (iv.ref === requestId || iv.end <= dayStart || iv.start >= dayEnd) continue
        if (skipLong && iv.hard) continue
        const g = Math.max(0, iv.start - endMs, startMs - iv.end)
        if (gap === undefined || g < gap) gap = g
      }
    }
    return gap === undefined ? undefined : gap / MINUTE_MS
  }

  /** Az első repülés-e a gépen aznap (SZB-05): meglévő és tervezett foglalásokkal. */
  isFirstFlightOfDay(resourceId: string, flightStartMs: number, excludeRequestId?: string): boolean {
    const date = localParts(flightStartMs, this.#calendar.tz).date
    for (const fs of this.#existing.flightStartsOn(resourceId, date)) {
      if (fs < flightStartMs) return false
    }
    for (const p of this.#placements) {
      if (p.standby || p.times.resourceId !== resourceId || p.request.id === excludeRequestId) continue
      if (p.times.flightStartMs < flightStartMs && localParts(p.times.flightStartMs, this.#calendar.tz).date === date) return false
    }
    return true
  }

  /**
   * Repül-e már a gép aznap másik foglalással (meglévő vagy tervezett, standby nélkül). Ha
   * igen, a foglalás nem nyit új gépnapot, tehát nem kell miatta újabb motorpróba.
   */
  aircraftFliesOnDay(resourceId: string, flightStartMs: number, excludeRequestId?: string): boolean {
    const date = localParts(flightStartMs, this.#calendar.tz).date
    if (this.#existing.flightStartsOn(resourceId, date).length > 0) return true
    return this.#placements.some(
      (p) => !p.standby && p.times.resourceId === resourceId && p.request.id !== excludeRequestId && localParts(p.times.flightStartMs, this.#calendar.tz).date === date,
    )
  }
}
