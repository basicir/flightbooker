import type { Settings } from '../config/schema'
import type { EffectiveStudent } from '../model/people'
import type { BookingRequest, ExistingBooking, HardCode, PlanWarning, Slot } from '../model/planning'
import type { EffectiveResource, ResourceKind } from '../model/resources'
import type { FlightRoute } from '../model/route'
import type { Snapshot } from '../model/snapshot'
import type { LocalDate } from '../model/time'
import type { LimitActivity } from '../limits/evaluate'
import { addDays, localParts, localToMs, MINUTE_MS, toIso, toMs } from '../time/zoned'
import type { HourAssessment } from '../weather/rating'
import type { MaintenanceLimits, MaintenanceProjection } from './maintenance'
import type { Familiarity } from './scoring'
import { severityOf } from './context/hardCodes'
import type { Evaluation, EvaluateOptions, EvaluationMode, Interval, Placement, PlanOptions, Times } from './context/types'
import { WeekCalendar } from './context/calendar'
import { Catalog } from './context/catalog'
import { WeatherView } from './context/weather'
import { ExistingBookings } from './context/existing'
import { LimitBook } from './context/limits'
import { AircraftBudget } from './context/aircraftBudget'
import { Occupancy } from './context/occupancy'
import { Evaluator } from './context/evaluate'

export { hoursText, shortDate } from './context/format'
export { HARD_CODE_LABELS, HARD_CODE_SEVERITY, acceptedLimitsOf, severityOf } from './context/hardCodes'
export type { Evaluation, EvaluateOptions, EvaluationMode, Placement, PlanOptions, Times } from './context/types'

/**
 * A tervezés kontextusa: a pillanatképből és a beállításokból előre kiszámolt adatok,
 * valamint egy jelölt hely teljes kiértékelése (kizáró feltételek, figyelmeztetések,
 * részpontok). Minden számítás determinisztikus. A részei a `context/` alatt (refaktor-terv 4.).
 */

export type { HardCode }

export class PlanningContext {
  readonly snapshot: Snapshot
  readonly settings: Settings
  readonly requests: readonly BookingRequest[]
  readonly tz: string
  readonly nowMs: number
  readonly today: LocalDate
  readonly weekDays: readonly LocalDate[]
  readonly horizonEnd: LocalDate
  readonly stepMinutes: number
  readonly replanning: boolean
  readonly bookings: readonly ExistingBooking[]
  /** A hét naptára (4.2): idő, munkaidő-ablak, tiltott időszak, napkelte és szürkület, jelölt kezdőidők. */
  readonly calendar: WeekCalendar
  /** Törzsadat (4.3): növendékek, erőforrások, flotta, limitszabályok, a kérés lehetséges gépei és termei. */
  readonly catalog: Catalog

  /** Időjárás (4.4): a repülőterek órái, az óránkénti megítélés, a repülés és a „rossz idő” megítélése. */
  readonly weather: WeatherView

  /** A FlightLoggerben már meglévő foglalások és indexeik (4.5). */
  readonly existing: ExistingBookings
  /** Limitek (4.6): alap-tevékenységek, a tervvel bővített naplók és változataik, limit-figyelmeztetések. */
  readonly limits: LimitBook
  /** Gépóra-keret (4.7): a gép kerete, a várható karbantartás, a keret-ellenőrzés. */
  readonly budget: AircraftBudget
  /** Foglaltság (4.8): elhelyezések, lefoglalások, motorpróba, foglaltsági index, csapatok, standby párok, feladatsor. */
  readonly occupancy: Occupancy
  /** Kiértékelés (4.9): kizáró feltételek, figyelmeztetések, részpontok. */
  readonly evaluator: Evaluator

  constructor(snapshot: Snapshot, settings: Settings, requests: readonly BookingRequest[], options: PlanOptions = {}) {
    this.snapshot = snapshot
    this.settings = settings
    this.requests = requests
    this.calendar = new WeekCalendar(snapshot, settings, options)
    this.catalog = new Catalog(snapshot, settings)
    this.weather = new WeatherView(snapshot, settings, requests, this.catalog)
    this.tz = this.calendar.tz
    this.nowMs = this.calendar.nowMs
    this.today = this.calendar.today
    this.weekDays = this.calendar.weekDays
    this.horizonEnd = this.calendar.horizonEnd
    this.stepMinutes = this.calendar.stepMinutes
    this.replanning = snapshot.previousPlan !== undefined
    this.existing = new ExistingBookings(snapshot, this.calendar, this.catalog)
    this.bookings = this.existing.bookings

    this.limits = new LimitBook(snapshot, settings, this.calendar, this.catalog, this.bookings)
    this.occupancy = new Occupancy(this.calendar, this.catalog, this.existing, this.limits)
    this.budget = new AircraftBudget(settings, this.calendar, this.catalog, this.existing, () => this.occupancy.budgetFlights())
    this.evaluator = new Evaluator({
      snapshot,
      settings,
      replanning: this.replanning,
      calendar: this.calendar,
      catalog: this.catalog,
      weather: this.weather,
      existing: this.existing,
      limits: this.limits,
      budget: this.budget,
      occupancy: this.occupancy,
    })
  }

  // ---------- gépóra-keret (SZB-06) ----------

  /** A gép kerete; `undefined`, ha a kirepülhető idő nincs megadva. */
  maintenanceLimitsOf(resourceId: string): MaintenanceLimits | undefined {
    return this.budget.maintenanceLimitsOf(resourceId)
  }

  /** A gép várható karbantartása a jelenlegi terv szerint. */
  maintenanceOutlook(resourceId: string): { limits: MaintenanceLimits; projection: MaintenanceProjection } | undefined {
    return this.budget.maintenanceOutlook(resourceId)
  }

  /** A repülés a gép keretének tételei között a saját tervezett repülés vagy az oktató FlightLogger-foglalása (SZB-20). */
  isOwnUsage(ref: string): boolean {
    return this.budget.isOwnUsage(ref)
  }

  timeText(ms: number): string {
    return this.calendar.timeText(ms)
  }

  // ---------- alapadatok ----------

  student(id: string): EffectiveStudent | undefined {
    return this.catalog.student(id)
  }

  /** Az erőforrás beállításai a géptípussal együtt (ERF-08, ERF-10). */
  resource(id: string): EffectiveResource {
    return this.catalog.resource(id)
  }

  resourceKind(id: string): ResourceKind {
    return this.catalog.resourceKind(id)
  }

  // ---------- közös briefing csapatok (KBR-01) ----------

  /**
   * A csapatok megadása a kiértékelések előtt. A csapat tagjai azonos időben kezdenek és végeznek,
   * ezért az oktató (és a gép a páron belül) egymás között nem ütközik; a tagok idejét a csapat
   * elrendezése adja, a motorpróba-igazítás nem mozdítja őket egyenként.
   */
  setTeams(teamOf: ReadonlyMap<string, string>, bookingsByTeam: ReadonlyMap<string, ReadonlySet<string>> = new Map()): void {
    this.occupancy.setTeams(teamOf, bookingsByTeam)
    this.#candidateCache.clear()
  }

  /** A FlightLoggerben már rögzített standby elméletek foglalásai repülésenként (HJ-072): a repülésnek nem ütközések. */
  setStandbyBookings(byFlight: ReadonlyMap<string, ReadonlySet<string>>): void {
    this.occupancy.setStandbyBookings(byFlight)
    this.#candidateCache.clear()
  }

  /** Feladatsorrend (ELS-05): növendékenként az automatikus feladatú igények sorban; `booked`: a FlightLogger-helyük. */
  setSequences(sequences: ReadonlyArray<readonly string[]>, booked: ReadonlyArray<{ readonly requestId: string; readonly slot: Slot }> = []): void {
    this.occupancy.setSequences(sequences, booked)
    this.#candidateCache.clear()
  }

  /** Két igény sorrendje a feladatsorban (ELS-05): negatív, ha `a` a korábbi; `undefined`, ha nem egy sorban vannak. */
  sequenceOrder(a: string, b: string): number | undefined {
    return this.occupancy.sequenceOrder(a, b)
  }

  /** Az igény csapata, ha egy közös briefing csapat tagja. */
  teamOf(requestId: string): string | undefined {
    return this.occupancy.teamOf(requestId)
  }

  // ---------- elhelyezések ----------

  get placements(): readonly Placement[] {
    return this.occupancy.placements
  }

  /** Az utolsó változtatás után mely elhelyezések ideje bővült a motorpróba miatt (H01). */
  get lastGrown(): ReadonlySet<string> {
    return this.occupancy.lastGrown
  }

  place(p: Placement): void {
    this.occupancy.place(p)
  }

  /** A (nem standby) elhelyezés kivétele. */
  unplace(requestId: string): void {
    this.occupancy.unplace(requestId)
  }

  /** Az elhelyezés jelenlegi ideje (a motorpróba-igazítással együtt). */
  timesOf(requestId: string, standby = false): Times | undefined {
    return this.occupancy.timesOf(requestId, standby)
  }

  /** Egy leendő elhelyezés ideje a motorpróbával igazítva (kézi döntésnél, H12). */
  withRunUp(request: BookingRequest, t: Times, keep: 'flight' | 'start' = 'flight'): Times {
    return this.occupancy.withRunUp(request, t, keep)
  }

  /**
   * Egy elhelyezés újraértékelése a jelenlegi idejével, önmaga nélkül: a motorpróba-igazítás
   * után ebből derül ki, ütközik-e valamivel (H01). A hozzá párosított standby elmélet nem ütközés (HJ-071).
   */
  reevaluate(requestId: string): Evaluation | undefined {
    return this.occupancy.withoutPlacement(requestId, (p) => this.evaluate(p.request, p.times, 'forced'))
  }

  /**
   * Az időpont lefoglalása; a mohó elhelyezés ezt kerüli. A `counted` (vállalt döntés) lefoglalás a gép keretébe
   * (HJ-005) és a limitekbe (HJ-012) is beszámít, a többi csak ütközés. Az `acceptedLimits` szabályaiban a vállalt
   * repülés a vállaláskori tervvel együtt értendő, ezért ott nem számít; ha hiányzik (régebbi döntés), egyikben sem.
   */
  reserve(p: Placement, options: { readonly counted?: boolean; readonly acceptedLimits?: readonly string[] } = {}): void {
    this.occupancy.reserve(p, options)
  }

  release(requestId: string): void {
    this.occupancy.release(requestId)
  }

  activityOf(request: BookingRequest, t: Times): LimitActivity {
    return this.limits.activityOf(request, t)
  }

  // ---------- időablak, időjárás ----------

  /** Az operációs idő és a munkaidő-ablak metszete a napon (ERF-09, SZB-13), percben. */
  windowFor(date: LocalDate): { start: number; end: number } | undefined {
    return this.calendar.windowFor(date)
  }

  /** Tiltott időszak (SZB-14, K35): a motor soha nem használja. */
  blockedPeriodHit(startMs: number, endMs: number): string | undefined {
    return this.calendar.blockedPeriodHit(startMs, endMs)
  }

  /** `icao`: útvonal-repülőtér; hiányában a bázis. */
  assessment(studentId: string | undefined, hourMs: number, icao?: string): HourAssessment | undefined {
    return this.weather.assessment(studentId, hourMs, icao)
  }

  /** Repülés: a legrosszabb óra a növendék limitjei szerint, helyi vagy útvonalas repülésnél (K27, SZB-19). */
  flightWeather(
    studentId: string,
    startMs: number,
    endMs: number,
    route?: FlightRoute,
  ): { raw: number; schoolViolated: boolean; known: boolean; thunder: boolean; missing: string[]; schoolViolatedAt: string[]; thunderAt: string[] } {
    return this.weather.flightWeather(studentId, startMs, endMs, route)
  }

  /** Elmélet és szimulátor: mennyire repülhető az óra a szóba jövő növendékek szerint (SZB-16); órák átlaga. */
  flyabilityRaw(startMs: number, endMs: number, priority: number = Number.POSITIVE_INFINITY): number {
    return this.weather.flyabilityRaw(startMs, endMs, priority)
  }

  // ---------- ütközések ----------

  /** Az oktató foglalt ideje a napon órában (meglévő és tervezett foglalások). */
  instructorHoursOn(date: LocalDate): number {
    return this.occupancy.instructorHoursOn(date)
  }

  /** Az oktató aznapi legközelebbi másik foglalása és a megadott idő közötti szünet percben (`undefined`: nincs más). */
  instructorGapMinutes(date: LocalDate, startMs: number, endMs: number, requestId: string): number | undefined {
    return this.occupancy.instructorGapMinutes(date, startMs, endMs, requestId)
  }

  /** Az első repülés-e a gépen aznap (SZB-05): meglévő és tervezett foglalásokkal. */
  isFirstFlightOfDay(resourceId: string, flightStartMs: number, excludeRequestId?: string): boolean {
    return this.occupancy.isFirstFlightOfDay(resourceId, flightStartMs, excludeRequestId)
  }

  /** Repül-e már a gép aznap másik foglalással (meglévő vagy tervezett, standby nélkül). */
  aircraftFliesOnDay(resourceId: string, flightStartMs: number, excludeRequestId?: string): boolean {
    return this.occupancy.aircraftFliesOnDay(resourceId, flightStartMs, excludeRequestId)
  }

  /** Időpontok egy kezdő (repülési vagy órakezdési) időpontból. */
  timesAt(request: BookingRequest, anchorMs: number, resourceId: string | undefined, classroomId: string | undefined): Times {
    const d = request.durations
    // Fix időpontnál a foglalás kezdete a megadott idő; a motorpróba a repülést tolja (Q1, H11).
    if (request.timing?.kind === 'fixed' && request.kind === 'flight' && resourceId && anchorMs === toMs(request.timing.start) + d.briefing * MINUTE_MS) {
      return this.withRunUp(request, { startMs: toMs(request.timing.start), endMs: anchorMs + (d.main + d.debriefing) * MINUTE_MS, flightStartMs: anchorMs, flightEndMs: anchorMs + d.main * MINUTE_MS, resourceId, classroomId }, 'start')
    }
    let briefing = d.briefing
    if (request.kind === 'flight' && resourceId && this.isFirstFlightOfDay(resourceId, anchorMs, request.id)) {
      briefing += this.resource(resourceId).engineRunUpMinutes
    }
    const flightEnd = anchorMs + d.main * MINUTE_MS
    return {
      startMs: anchorMs - briefing * MINUTE_MS,
      endMs: flightEnd + d.debriefing * MINUTE_MS,
      flightStartMs: anchorMs,
      flightEndMs: flightEnd,
      resourceId,
      classroomId,
    }
  }

  timesOfSlot(slot: Slot): Times {
    const start = toMs(slot.start)
    const end = toMs(slot.end)
    return {
      startMs: start,
      endMs: end,
      flightStartMs: slot.flightStart ? toMs(slot.flightStart) : start,
      flightEndMs: slot.flightEnd ? toMs(slot.flightEnd) : end,
      resourceId: slot.resourceId,
      classroomId: slot.classroomId,
    }
  }

  /**
   * Egy döntésben rögzített hely ideje az igény jelenlegi időtartamaival. A döntés a repülés
   * (elméletnél az óra) kezdetét rögzíti; ha azóta a feladat vagy az időtartam változott
   * (például 2 órásról másfél órásra), a foglalás vége és a briefing kezdete ehhez igazodik,
   * nem a döntéskori hosszt tartja meg. A motorpróbát a `withRunUp` teszi hozzá.
   */
  timesOfDecision(request: BookingRequest, slot: Slot): Times {
    const t = this.timesOfSlot(slot)
    const d = request.durations
    if (request.kind === 'theory') {
      const end = t.startMs + (d.briefing + d.main + d.debriefing) * MINUTE_MS
      return { ...t, endMs: end, flightStartMs: t.startMs, flightEndMs: end }
    }
    const flightEnd = t.flightStartMs + d.main * MINUTE_MS
    return { ...t, startMs: t.flightStartMs - d.briefing * MINUTE_MS, flightEndMs: flightEnd, endMs: flightEnd + d.debriefing * MINUTE_MS }
  }

  /**
   * Rögzítettnek jelölt, a FlightLoggerből még le nem hozott hely ideje (H02). Ha az igény
   * időtartama a rögzítés óta nem változott, a rögzített hely pontosan marad (a briefing a
   * motorpróbát is tartalmazhatja). Ha a feladat vagy az időtartam azóta változott (például 2
   * órásról másfél órásra), a repülés kezdete marad, a hossz az igény mostani időtartamát
   * követi, mint a döntéseknél (`timesOfDecision`).
   */
  timesOfRecorded(request: BookingRequest, slot: Slot): Times {
    const t = this.timesOfSlot(slot)
    // A csapattag helye a csapat elrendezéséből jött: pontosan marad (KBR-01).
    if (this.occupancy.isTeamMember(request.id)) return t
    const d = request.durations
    const minutes = (ms: number): number => Math.round(ms / MINUTE_MS)
    if (request.kind === 'theory') {
      return minutes(t.endMs - t.startMs) === d.briefing + d.main + d.debriefing ? t : this.timesOfDecision(request, slot)
    }
    const runUp = t.resourceId ? this.resource(t.resourceId).engineRunUpMinutes : 0
    const briefing = minutes(t.flightStartMs - t.startMs)
    const same =
      minutes(t.flightEndMs - t.flightStartMs) === d.main &&
      minutes(t.endMs - t.flightEndMs) === d.debriefing &&
      (briefing === d.briefing || briefing === d.briefing + runUp)
    return same ? t : this.withRunUp(request, this.timesOfDecision(request, slot))
  }

  slotOf(t: Times, request: BookingRequest): Slot {
    return {
      start: toIso(t.startMs),
      end: toIso(t.endMs),
      ...(request.kind === 'theory' ? {} : { flightStart: toIso(t.flightStartMs), flightEnd: toIso(t.flightEndMs) }),
      ...(t.resourceId ? { resourceId: t.resourceId } : {}),
      ...(t.classroomId ? { classroomId: t.classroomId } : {}),
    }
  }

  // ---------- kiértékelés ----------

  /**
   * NOV-04: preferált gép vagy típus. Ha a gép nem preferált, de egy preferált géppel azonos
   * típusú, az „azonos típus” (közel olyan jó, mint a preferált).
   */
  familiarity(student: EffectiveStudent | undefined, resourceId: string): Familiarity {
    return this.catalog.familiarity(student, resourceId)
  }

  /**
   * Egy jelölt hely teljes kiértékelése. `normal` módban kizáró sértésnél `undefined`: ilyenkor
   * az olcsó vizsgálatok után azonnal kilép, a limiteket és a karbantartást nem számolja (H04).
   */
  evaluate(request: BookingRequest, times: Times, mode: EvaluationMode, options: EvaluateOptions = {}): Evaluation | undefined {
    return this.evaluator.evaluate(request, times, mode, options, true)
  }

  // ---------- jelöltek gyorsítótára (H04) ----------
  // A mohó kör minden elhelyezés után minden hátralévő igény minden jelöltjét újra megnézi.
  // Egy elhelyezés csak az azonos napra, gépre (teremre) vagy növendékre eső jelölteket
  // érinti; a többi eredménye megtartható. A limitek több napra nyúlnak, ezért azokat minden
  // körben frissen számoljuk. A változásokat verziószámok jelzik.
  readonly #limitCache = new Map<string, { warnings: PlanWarning[]; exceeded: boolean }>()
  #limitCacheVersion = -1
  /** Igényenként, géppenként (teremenként), a repülés kezdete szerint. */
  readonly #candidateCache = new Map<string, Map<string, Map<number, { readonly dv: number; readonly pv: number; readonly sv: number; readonly startMs: number; readonly endMs: number; readonly base: Evaluation | undefined; lv: number; full: Evaluation | undefined }>>>()


  /**
   * Jelölt kiértékelése `normal` módban, gyorsítótárral. Ugyanazt adja, mint az
   * `evaluate(…, 'normal')`, csak a változatlan jelölteket nem számolja újra.
   */
  evaluateCandidate(request: BookingRequest, times: Times): Evaluation | undefined {
    let byPlace = this.#candidateCache.get(request.id)
    if (!byPlace) this.#candidateCache.set(request.id, (byPlace = new Map()))
    const placeKey = times.resourceId ?? times.classroomId ?? ''
    let byStart = byPlace.get(placeKey)
    if (!byStart) byPlace.set(placeKey, (byStart = new Map()))
    const v = this.occupancy.versions
    const dv = v.date.get(localParts(times.startMs, this.tz).date) ?? 0
    const pv = (times.resourceId ? (v.place.get(times.resourceId) ?? 0) : 0) + (times.classroomId ? (v.place.get(times.classroomId) ?? 0) : 0)
    let sv = 0
    for (const id of request.studentIds) sv += v.student.get(id) ?? 0
    let hit = byStart.get(times.flightStartMs)
    if (!hit || hit.dv !== dv || hit.pv !== pv || hit.sv !== sv || hit.startMs !== times.startMs || hit.endMs !== times.endMs) {
      hit = { dv, pv, sv, startMs: times.startMs, endMs: times.endMs, base: this.evaluator.evaluate(request, times, 'normal', {}, false), lv: -1, full: undefined }
      byStart.set(times.flightStartMs, hit)
    }
    if (!hit.base) return undefined
    if (hit.lv !== this.occupancy.limitsVersion) {
      // A limit csak az időponttól függ, a géptől nem: az azonos idejű jelöltek osztoznak rajta.
      if (this.#limitCacheVersion !== this.occupancy.limitsVersion) {
        this.#limitCache.clear()
        this.#limitCacheVersion = this.occupancy.limitsVersion
      }
      const limitKey = `${request.id}|${times.startMs}|${times.endMs}|${times.flightStartMs}|${times.flightEndMs}`
      let limits = this.#limitCache.get(limitKey)
      if (!limits) this.#limitCache.set(limitKey, (limits = this.limits.warnings(request, times)))
      const base = hit.base
      hit.full = limits.warnings.length === 0 ? base : { ...base, subScores: { ...base.subScores }, warnings: [...base.warnings, ...limits.warnings], needsApproval: base.needsApproval || limits.exceeded }
      hit.lv = this.occupancy.limitsVersion
    }
    return hit.full
  }

  setScarcity(e: Evaluation, scarcity: number): void {
    this.evaluator.setScarcity(e, scarcity)
  }

  /** A kérés lehetséges erőforrásai (NOV-03) vagy termei (ERF-07). */
  resourcesFor(request: BookingRequest): Array<{ resourceId?: string; classroomId?: string }> {
    return this.catalog.resourcesFor(request)
  }

  /**
   * Résekhez igazított kezdőidők a rácson kívül (5 percre kerekítve). A gép csak a repülés
   * idejére és a fordulóidőre foglalt, ezért egy szűk lyukba úgy fér be a repülés, ha
   * közvetlenül egy gépfoglalás után kezdődik, vagy épp a következő előtt ér véget; az oktató
   * és a növendék foglalásainál ugyanez a briefinggel és a debriefinggel számolva.
   */
  gapAnchorsFor(request: BookingRequest, resourceId: string): number[] {
    if (request.kind === 'theory' || request.timing?.kind === 'fixed') return []
    const d = request.durations
    const step = 5 * MINUTE_MS
    const up = (ms: number): number => Math.ceil(ms / step) * step
    const down = (ms: number): number => Math.floor(ms / step) * step
    const weekStart = localToMs(this.weekDays[0]!, 0, this.tz)
    const weekEnd = localToMs(addDays(this.horizonEnd, 1), 0, this.tz)
    const intervals = (key: string): Interval[] => [...(this.existing.intervals.get(key) ?? []), ...(this.occupancy.intervals.get(key) ?? [])]
    const result = new Set<number>()
    // A nap első jelöltje a nyitás + briefing + motorpróba (A5): a rács nélkül akár 25
    // perccel később indulna a nap első repülése.
    if (request.kind === 'flight') {
      const runUp = this.resource(resourceId).engineRunUpMinutes
      for (const date of this.weekDays) {
        const w = date >= this.today ? this.windowFor(date) : undefined
        if (!w) continue
        const m = Math.ceil((w.start + d.briefing + runUp) / 5) * 5
        if (m + d.main + d.debriefing <= w.end) result.add(localToMs(date, m, this.tz))
      }
    }
    const turnaround = this.resource(resourceId).turnaroundMinutes * MINUTE_MS
    for (const iv of intervals(`res:${resourceId}`)) {
      result.add(up(iv.end))
      result.add(down(iv.start - turnaround - d.main * MINUTE_MS))
    }
    for (const key of ['instr', ...request.studentIds.map((id) => `stu:${id}`)]) {
      for (const iv of intervals(key)) {
        result.add(up(iv.end + d.briefing * MINUTE_MS))
        result.add(down(iv.start - (d.main + d.debriefing) * MINUTE_MS))
      }
    }
    return [...result]
      .filter((ms) => ms - d.briefing * MINUTE_MS >= Math.max(this.nowMs, weekStart) && ms < weekEnd)
      .sort((a, b) => a - b)
  }

  /**
   * Miért nincs hely (TRV-16): minden jelöltet kiértékel a kizáró feltételek gyűjtésével,
   * és megszámolja, melyik feltétel hányszor zárta ki a helyet. A legkevesebb akadállyal
   * járó jelöltet is visszaadja, mert az mutatja meg, mi hiányzik a legkevésbé.
   */
  diagnoseNoSlot(request: BookingRequest):
    | { readonly kind: 'noResource' }
    | { readonly kind: 'noTime' }
    | { readonly kind: 'blocked'; readonly checked: number; readonly counts: ReadonlyArray<readonly [HardCode, number]>; readonly closest?: { readonly times: Times; readonly codes: readonly HardCode[]; readonly details: readonly string[] } } {
    const resources = this.resourcesFor(request)
    if (resources.length === 0) return { kind: 'noResource' }
    const base = this.anchorsFor(request)
    if (base.length === 0) return { kind: 'noTime' }
    const counts = new Map<HardCode, number>()
    let checked = 0
    let closest: { times: Times; codes: readonly HardCode[]; details: readonly string[] } | undefined
    const consider = (times: Times, e: Evaluation): void => {
      const codes = e.hardCodes
      if (codes.length === 0 || codes.includes('past')) return
      const better = !closest || severityOf(codes) < severityOf(closest.codes) || (severityOf(codes) === severityOf(closest.codes) && codes.length < closest.codes.length)
      if (better) closest = { times, codes, details: [...new Set(e.hardViolations)] }
    }
    // Éjszakai feladatnál a szürkület vége a munkaidőn kívül is jelölt a kényszerítéshez:
    // inkább túlóra, mint éjszakai feladat nappal.
    const duskAnchors: number[] = []
    if (request.kind === 'flight' && !request.daylightOnly && request.timing?.kind !== 'fixed') {
      for (const date of this.weekDays) {
        const dusk = date >= this.today ? this.calendar.twilight(date).dusk : undefined
        if (dusk === undefined) continue
        const anchor = Math.ceil(dusk / (5 * MINUTE_MS)) * 5 * MINUTE_MS
        if (anchor - request.durations.briefing * MINUTE_MS >= this.nowMs) duskAnchors.push(anchor)
      }
    }
    for (const r of resources) {
      const anchors = r.resourceId ? [...new Set([...base, ...this.gapAnchorsFor(request, r.resourceId)])].sort((a, b) => a - b) : base
      for (const anchor of anchors) {
        const times = this.timesAt(request, anchor, r.resourceId, r.classroomId)
        const e = this.evaluate(request, times, 'forced')
        if (!e) continue
        checked++
        for (const c of e.hardCodes) counts.set(c, (counts.get(c) ?? 0) + 1)
        consider(times, e)
      }
      for (const anchor of duskAnchors) {
        if (anchors.includes(anchor)) continue
        const times = this.timesAt(request, anchor, r.resourceId, r.classroomId)
        const e = this.evaluate(request, times, 'forced')
        if (e) consider(times, e)
      }
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    return { kind: 'blocked', checked, counts: sorted, ...(closest ? { closest } : {}) }
  }

  /** Az esti polgári szürkület vége a napon (éjszakai repülés legkorábbi kezdete), ha ismert. */
  duskOf(date: LocalDate): number | undefined {
    return this.calendar.duskOf(date)
  }

  /** Jelölt kezdő időpontok a héten: a rács pontjai az operációs időn belül. */
  anchorsFor(request: BookingRequest): number[] {
    return this.calendar.anchorsFor(request)
  }
}
