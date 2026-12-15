import { requestPriorityOf } from '../../config/operations'
import type { Settings } from '../../config/schema'
import type { EffectiveStudent } from '../../model/people'
import { theoryHeadcount, type BookingRequest, type HardCode, type PlanWarning } from '../../model/planning'
import type { Snapshot } from '../../model/snapshot'
import type { LocalDate } from '../../model/time'
import { isRouteFlight } from '../../route/timing'
import { daysBetween, HOUR_MS, localParts, MINUTE_MS, overlaps, toMs, weekdayIndex } from '../../time/zoned'
import {
  badWeatherFitScore,
  criteriaFor,
  dayOrderScore,
  instructorLoadScore,
  continuityScore,
  avoidFirstFlightScore,
  longNoFlyScore,
  preferredAircraftScore,
  preferredClassroomScore,
  classroomSizeScore,
  priorityScore,
  stabilityScore,
  weatherFlightScore,
  weigh,
  type SubScores,
} from '../scoring'
import type { AircraftBudget } from './aircraftBudget'
import type { WeekCalendar } from './calendar'
import type { Catalog } from './catalog'
import type { ExistingBookings } from './existing'
import type { LimitBook } from './limits'
import type { Occupancy } from './occupancy'
import type { Evaluation, EvaluateOptions, EvaluationMode, Interval, ObstacleCode, Times } from './types'
import type { WeatherView } from './weather'

/** A kiértékelés bemenetei: a pillanatkép, a beállítások és a kontextus részei. */
export interface EvaluatorParts {
  readonly snapshot: Snapshot
  readonly settings: Settings
  /** Újratervezés: van korábbi terv (a stabilitás részpontja). */
  readonly replanning: boolean
  readonly calendar: WeekCalendar
  readonly catalog: Catalog
  readonly weather: WeatherView
  readonly existing: ExistingBookings
  readonly limits: LimitBook
  readonly budget: AircraftBudget
  readonly occupancy: Occupancy
}

/**
 * Egy jelölt hely teljes kiértékelése (refaktor-terv 4.9): a kizáró feltételek (kódokkal), a figyelmeztetések (a
 * jóváhagyást igénylőkkel) és a részpontok, a kontextus részeiből. Determinisztikus; a saját gyorsítótára csak a
 * ráérési sávokat tartja.
 */
export class Evaluator {
  readonly #snapshot: Snapshot
  readonly #settings: Settings
  readonly #replanning: boolean
  readonly #calendar: WeekCalendar
  readonly #catalog: Catalog
  readonly #weather: WeatherView
  readonly #existing: ExistingBookings
  readonly #limits: LimitBook
  readonly #budget: AircraftBudget
  readonly #occupancy: Occupancy

  constructor(parts: EvaluatorParts) {
    this.#snapshot = parts.snapshot
    this.#settings = parts.settings
    this.#replanning = parts.replanning
    this.#calendar = parts.calendar
    this.#catalog = parts.catalog
    this.#weather = parts.weather
    this.#existing = parts.existing
    this.#limits = parts.limits
    this.#budget = parts.budget
    this.#occupancy = parts.occupancy
  }

  /**
   * Egy jelölt hely kiértékelése. `normal` módban kizáró sértésnél `undefined`: ilyenkor az olcsó vizsgálatok után
   * azonnal kilép (H04). `withLimits`: a limit-figyelmeztetéseket is számolja (a jelöltek gyorsítótára külön teszi
   * hozzá őket).
   */
  evaluate(request: BookingRequest, times: Times, mode: EvaluationMode, options: EvaluateOptions, withLimits: boolean): Evaluation | undefined {
    const hard: string[] = []
    const hardCodes: HardCode[] = []
    const hardDetails: Array<{ code: HardCode; message: string }> = []
    const fail = (code: HardCode, message: string): void => {
      hard.push(message)
      hardDetails.push({ code, message })
      if (!hardCodes.includes(code)) hardCodes.push(code)
    }
    const warnings: PlanWarning[] = []
    let needsApproval = false
    let planClash = false
    const approvalCodes: ObstacleCode[] = []
    /** `code`: a jóváhagyást kérő figyelmeztetés fajtája; enélkül a figyelmeztetés csak tájékoztat. */
    const warn = (w: PlanWarning, code?: ObstacleCode): void => {
      warnings.push(w)
      if (code === undefined) return
      needsApproval = true
      approvalCodes.push(code)
    }
    const quick = mode === 'normal'
    const t = times
    // Kézi döntés visszajátszásakor a saját motorpróba is ideiglenes (HJ-008): a gépen aznap korábbi repülést a mohó
    // kör még tehet, ezért az oktatót, a növendéket, a tiltott időszakot és az időablakot a mag-időtől nézzük.
    const ownStart =
      options.provisionalOwnRunUp === true && request.kind === 'flight' && t.resourceId && !this.#occupancy.isTeamMember(request.id)
        ? Math.max(t.startMs, t.flightStartMs - request.durations.briefing * MINUTE_MS)
        : t.startMs
    const local = localParts(t.startMs, this.#calendar.tz)
    const date = local.date
    const leadDays = daysBetween(this.#calendar.today, date)

    if (t.startMs < this.#calendar.nowMs) fail('past', 'a tervezés pillanata előtti időpont')
    const window = this.#calendar.windowFor(date)
    const endLocal = localParts(t.endMs, this.#calendar.tz)
    if (!window) fail('window', 'aznap nincs operáció vagy munkaidő')
    else if (localParts(ownStart, this.#calendar.tz).minutes < window.start || endLocal.date !== date || endLocal.minutes > window.end) {
      fail('window', 'az operációs időn vagy a munkaidő-ablakon kívül')
    }
    // TRV-02: „csak ezeken belül” – a foglalás kezdete egy megadott időablakba essen.
    if (request.timing?.kind === 'preferred' && request.timing.onlyWithin && !request.timing.windows.some((w) => t.startMs >= toMs(w.start) && t.startMs <= toMs(w.end))) {
      fail('timeWindow', 'a kezdése a megadott időablakokon kívül esik (csak azokon belül helyezhető el)')
    }
    if (quick && hard.length > 0) return undefined
    const blocked = this.#calendar.blockedPeriodHit(ownStart, t.endMs)
    if (blocked) fail('blocked', `tiltott időszakra esik (${blocked})`)

    const studentId = request.studentIds[0]
    const student = studentId ? this.#catalog.student(studentId) : undefined

    // Erőforrás és terem
    if (request.kind !== 'theory') {
      if (!t.resourceId) fail('resource', 'nincs gép megadva')
      else {
        const kind = this.#catalog.resourceKind(t.resourceId)
        const fleet = this.#catalog.fleetEntry(t.resourceId)
        if (!fleet || fleet.disabled) fail('resource', 'a gép inaktív')
        if (request.kind === 'flight' && kind !== 'aircraft') fail('resource', 'repüléshez repülőgép kell')
        if (request.kind === 'simulator' && kind !== 'simulator') fail('resource', 'szimulátor kell')
      }
    } else if (t.classroomId) {
      const capacity = this.#settings.classrooms[t.classroomId]?.capacity
      if (capacity !== undefined && capacity < theoryHeadcount(request)) fail('roomSize', 'a terem kicsi')
    }

    // Nappali feladat (SZB-12). Az Open-Meteo napkeltéje és napnyugtája hiányában a repülőtér
    // koordinátáiból számolunk; repülőtér nélkül nappali feladat nem tervezhető (H03).
    if (request.kind === 'flight' && request.daylightOnly) {
      const d = this.#calendar.daylight(date)
      if (!d) fail('daylight', 'nappali feladat, de a napkelte és a napnyugta nem ismert (nincs megadva a repülőtér)')
      else if (t.flightStartMs < d.sunrise || t.flightEndMs > d.sunset) fail('daylight', 'nappali feladat sötétben')
    }
    // Éjszakai feladat: maga a repülés az esti polgári szürkület után (vagy a hajnali előtt);
    // a briefing ennél korábban is kezdődhet.
    if (request.kind === 'flight' && !request.daylightOnly) {
      const n = this.#calendar.twilight(date)
      const afterDusk = n.dusk !== undefined && t.flightStartMs >= n.dusk
      const beforeDawn = n.dawn !== undefined && t.flightEndMs <= n.dawn
      if ((n.dusk !== undefined || n.dawn !== undefined) && !afterDusk && !beforeDawn) fail('night', 'éjszakai feladat a polgári szürkület előtt')
    }
    if (quick && hard.length > 0) return undefined

    // Ütközések: hosszú foglalás és karbantartás kizáró; más foglalás kettős foglalás (SZB-04).
    // Standby elméletnél a párosított repülés (és maga az elmélet) nem ütközés (H06), a repülésnek pedig a vele
    // szándékosan egy időbe tett standby elmélet (HJ-071, HJ-072).
    const ignoreRefs = options.ignoreRefs
    const ownStandbys = this.#occupancy.ownStandbyRefsOf(request.id)
    const standbyBookings = this.#occupancy.standbyBookingsOf(request.id)
    const ignored = (ref: string): boolean => ignoreRefs?.has(ref) === true || ownStandbys?.has(ref) === true || standbyBookings?.has(ref) === true
    const provisional = options.provisionalRunUp === true
    // A csapattársak egymással nem ütköznek: azonos az idejük, és egymás után repülnek (KBR-01).
    const team = this.#occupancy.teamOf(request.id)
    const mateBookings = team !== undefined ? this.#occupancy.teamBookingsOf(team) : undefined
    const mate = (ref: string): boolean => team !== undefined && this.#occupancy.teamOf(ref) === team
    const planned = (key: string, start: number, end: number): boolean =>
      (this.#occupancy.intervals.get(key) ?? []).some((iv) => overlaps(start, end, provisional ? (iv.core ?? iv.start) : iv.start, iv.end) && iv.ref !== request.id && !ignored(iv.ref) && !mate(iv.ref))
    const check = (key: string, label: string, code: HardCode, start: number, end: number): void => {
      if (planned(key, start, end)) {
        planClash = true
        fail(code, `ütközik a tervezett foglalással (${label})`)
      }
      for (const iv of this.#conflicts(this.#existing.intervals, key, start, end)) {
        if (mateBookings?.has(iv.ref) || ignored(iv.ref)) continue
        if (iv.hard) fail(code, `${label}: kiesés vagy karbantartás`)
        else warn({ kind: 'doubleBooking', message: `Kettős foglalás: ${label}`, requestId: request.id }, code)
      }
    }
    check('instr', 'oktató', 'instructorBusy', ownStart, t.endMs)
    for (const id of request.studentIds) check(`stu:${id}`, 'növendék', 'studentBusy', ownStart, t.endMs)
    // Feladatsorrend (ELS-05): a növendék sorban korábbi feladata előtte, a későbbi utána legyen.
    const sequence = this.#occupancy.sequenceOf(request.id)
    if (sequence) {
      sequence.members.forEach((other, index) => {
        if (index === sequence.index) return
        const o = this.#occupancy.sequenceTimes(other)
        if (!o) return
        if (index < sequence.index && t.startMs < o.endMs) fail('order', `a növendék sorban korábbi feladata (${this.#calendar.shortLabel(o.startMs)}) után kell következnie`)
        if (index > sequence.index && t.endMs > o.startMs) fail('order', `a növendék sorban későbbi feladata (${this.#calendar.shortLabel(o.startMs)}) előtt kell lennie`)
      })
    }
    // A gép csak a repülés idejére (és utána a fordulóidőre) foglalt; a briefing és a
    // debriefing alatt más repülhet vele.
    if (t.resourceId) {
      const turnaround = this.#catalog.resource(t.resourceId).turnaroundMinutes * MINUTE_MS
      check(`res:${t.resourceId}`, 'gép', 'aircraftBusy', t.flightStartMs, t.flightEndMs + turnaround)
    }
    if (t.classroomId) {
      if (planned(`room:${t.classroomId}`, t.startMs, t.endMs)) {
        planClash = true
        fail('roomBusy', 'a terem foglalt (terv)')
      }
      if (this.#conflicts(this.#existing.intervals, `room:${t.classroomId}`, t.startMs, t.endMs).some((iv) => !ignored(iv.ref))) fail('roomBusy', 'a terem foglalt')
    }
    if (quick && hard.length > 0) return undefined

    // Időjárás (7.4): 0–2 napon belül az iskolai minimumon kívüli óra kizáró
    let weatherRaw: number
    let weatherKnown: boolean
    if (request.kind === 'flight' && studentId) {
      const route = isRouteFlight(request) ? request.route : undefined
      const w = this.#weather.flightWeather(studentId, t.flightStartMs, t.flightEndMs, route)
      weatherRaw = w.raw
      weatherKnown = w.known
      const where = (list: readonly string[]): string => (route && list.length > 0 ? ` (${list.join(', ')})` : '')
      if (w.schoolViolated && leadDays <= 2) fail('weather', `az iskolai időjárási minimumon kívül${where(w.schoolViolatedAt)}`)
      if (w.thunder) warn({ kind: 'weatherRisk', message: `Zivatarveszély az előrejelzés szerint (CAPE vagy zivatar-kód)${where(w.thunderAt)}.`, requestId: request.id })
      if (w.missing.length > 0 && w.known) warn({ kind: 'missingData', message: `Nincs előrejelzés az útvonal repülőterére: ${w.missing.join(', ')}.`, requestId: request.id })
    } else {
      weatherRaw = this.#weather.flyabilityRaw(t.flightStartMs, t.flightEndMs, requestPriorityOf(this.#settings, request))
      weatherKnown = this.#weather.hasForecast(t.flightStartMs, t.flightEndMs)
    }
    if (quick && hard.length > 0) return undefined

    // Gépóra-keret és várható karbantartás (SZB-06): a karbantartásra eső repülés kizáró
    let reserve: number | undefined
    let provisionalReserve: string | undefined
    if (request.kind === 'flight' && t.resourceId) {
      const outlook = this.#budget.maintenanceCheck(request, t)
      if (!outlook) {
        warn({ kind: 'staleData', message: 'Nincs megadva a gép kirepülhető ideje.', requestId: request.id })
      } else {
        if (outlook.violation) {
          if (options.provisionalBudget === true) provisionalReserve = outlook.violation
          else fail('reserve', outlook.violation)
        }
        reserve = outlook.reserve
      }
    }
    if (quick && hard.length > 0) return undefined

    // Ráérés (SZB-03): figyelmeztetéssel engedhető. Standbynál az oktató a repülés miatt ott van.
    for (const id of mode === 'standby' ? request.studentIds : [this.#snapshot.instructorId, ...request.studentIds]) {
      const issue = this.#availabilityIssue(id, ownStart, t.endMs)
      if (issue) warn({ kind: 'outsideAvailability', message: `Ráérésen kívül: ${id === this.#snapshot.instructorId ? 'oktató' : 'növendék'}, ${issue}`, requestId: request.id }, id === this.#snapshot.instructorId ? 'instructorUnavailable' : 'studentUnavailable')
    }

    // Limitek (LIM-01–06): túllépés csak jóváhagyással. A standby a repülés idejét váltja ki.
    if (mode !== 'standby' && withLimits) {
      const limits = this.#limits.warnings(request, t)
      for (const w of limits.warnings) warn(w, w.kind === 'limitExceeded' ? 'limit' : undefined)
    }

    if (hard.length > 0 && mode === 'normal') return undefined
    if (hard.length > 0) {
      warnings.push({ kind: 'hardConstraintOverridden', message: `Kézi felülbírálás: ${hard.join('; ')}`, requestId: request.id })
    }

    // Részpontok
    const subScores: SubScores = {}
    const dayHours = this.#occupancy.instructorHoursOn(date) + (mode === 'standby' ? 0 : (t.endMs - t.startMs) / HOUR_MS)
    subScores.instructorLoad = instructorLoadScore(dayHours)
    // A standby elmélet nem az oktató saját ideje (a repülés helyett tartja), nem nyit szünetet.
    if (mode !== 'standby') subScores.instructorContinuity = continuityScore(this.#occupancy.instructorGapMinutes(date, t.startMs, t.endMs, request.id))
    // Növendék napi elosztása (docs/csapat-elosztas-terv.md): 1, ha a növendéknek aznap nincs másik órája, különben 0.
    if ((request.kind === 'flight' || request.kind === 'simulator') && studentId) subScores.studentDaySpread = this.#hasOtherLessonOn(studentId, date, request.id, ignored) ? 0 : 1
    if (request.kind === 'flight') {
      subScores.weatherFlight = weatherFlightScore(weatherRaw, leadDays)
      const fam = t.resourceId ? this.#catalog.familiarity(student, t.resourceId) : 'noPreference'
      subScores.preferredAircraft = preferredAircraftScore(fam)
      if (t.resourceId && this.#catalog.resourceKind(t.resourceId) === 'aircraft') {
        subScores.avoidFirstFlight = avoidFirstFlightScore(this.#occupancy.aircraftFliesOnDay(t.resourceId, t.flightStartMs, request.id))
      }
      if (studentId) {
        const days = this.#daysSinceLastFlight(studentId, date, t.flightStartMs, request.id)
        if (days !== undefined) {
          subScores.longNoFly = longNoFlyScore(days, student?.longNoFlyDays ?? this.#settings.defaults.longNoFlyDays, weekdayIndex(date), fam)
        }
      }
      // Megadott óraszám nélkül a gép kevésbé ajánlott (A9): a kerete nem ismert.
      subScores.aircraftReserve = reserve ?? 0.2
    } else {
      subScores.badWeatherFit = badWeatherFitScore(weatherRaw, leadDays)
      // NOV-04: preferált szimulátor. Csak akkor számít, ha a növendéknek van preferált szimulátora.
      const fam = request.kind === 'simulator' && t.resourceId ? this.#catalog.familiarity(student, t.resourceId) : 'noPreference'
      if (fam !== 'noPreference') subScores.preferredAircraft = preferredAircraftScore(fam)
    }
    if (request.kind !== 'theory') {
      subScores.priority = priorityScore(student?.priority ?? this.#settings.defaults.studentPriority)
      subScores.dayOrder = dayOrderScore(this.#dayOrderOffset(student, date, t.flightStartMs, request.id))
      subScores.scarcity = 0
    } else if (t.classroomId) {
      subScores.preferredClassroom = preferredClassroomScore(this.#catalog.isPreferredClassroom(request, t.classroomId))
      // Kézzel megadott terem esetén az oktató döntése számít, nem a méret.
      if (!request.preferredClassroomId) {
        subScores.classroomSize = classroomSizeScore(this.#settings.classrooms[t.classroomId]?.capacity, this.#catalog.smallestFittingCapacity(request))
      }
    }
    const previous = this.#snapshot.previousPlan?.[request.id]
    if (this.#replanning && previous) {
      // Repülésnél a repülés kezdete az összevetés alapja: a motorpróba és a briefing hossza a foglalás
      // kezdetét mozgathatja, a repülés ideje ettől változatlan (HJ-035).
      const prevFlightStart = request.kind === 'flight' ? previous.flightStart : undefined
      const prevAnchor = toMs(prevFlightStart ?? previous.start)
      const anchor = prevFlightStart !== undefined ? t.flightStartMs : t.startMs
      const change =
        prevAnchor === anchor && previous.resourceId === t.resourceId && previous.classroomId === t.classroomId
          ? 'unchanged'
          : localParts(prevAnchor, this.#calendar.tz).date !== localParts(anchor, this.#calendar.tz).date
            ? 'otherDay'
            : Math.abs(prevAnchor - anchor) <= 2 * HOUR_MS
              ? 'sameDayNear'
              : 'sameDayFar'
      subScores.planStability = stabilityScore(change)
    }

    return {
      request,
      times: t,
      date,
      leadDays,
      weatherRaw,
      weatherKnown,
      planClash,
      hardViolations: hard,
      hardCodes,
      hardDetails,
      needsApproval,
      approvalCodes,
      warnings,
      subScores,
      weighted: weigh(subScores, criteriaFor(request.kind, this.#replanning), this.#settings.weights),
      ...(provisionalReserve !== undefined ? { provisionalReserve } : {}),
    }
  }

  setScarcity(e: Evaluation, scarcity: number): void {
    if (e.request.kind === 'theory') return
    e.subScores.scarcity = scarcity
    e.weighted = weigh(e.subScores, criteriaFor(e.request.kind, this.#replanning), this.#settings.weights)
  }

  #conflicts(map: ReadonlyMap<string, Interval[]>, key: string, start: number, end: number): Interval[] {
    return (map.get(key) ?? []).filter((iv) => overlaps(start, end, iv.start, iv.end))
  }

  #daysSinceLastFlight(studentId: string, date: LocalDate, beforeMs: number, requestId: string): number | undefined {
    // Ha a héten már van korábbi repülése, attól számítunk (a sürgősség megszűnik).
    let latest: number | undefined
    for (const fs of this.#existing.futureFlightsOf(studentId)) {
      if (fs < beforeMs) latest = Math.max(latest ?? 0, fs)
    }
    for (const p of this.#occupancy.placements) {
      if (p.standby || p.request.kind !== 'flight' || p.request.id === requestId || !p.request.studentIds.includes(studentId)) continue
      if (p.times.flightStartMs < beforeMs) latest = Math.max(latest ?? 0, p.times.flightStartMs)
    }
    if (latest !== undefined) return daysBetween(localParts(latest, this.#calendar.tz).date, date)
    if (!Object.hasOwn(this.#snapshot.lastFlightAt, studentId)) return undefined
    const last = this.#snapshot.lastFlightAt[studentId]
    if (last === null || last === undefined) return Number.POSITIVE_INFINITY
    return daysBetween(localParts(toMs(last), this.#calendar.tz).date, this.#calendar.today)
  }

  /** Van-e a növendéknek a napon másik repülése vagy szimulátora: a tervben (standby nélkül) vagy a FlightLoggerben. */
  #hasOtherLessonOn(studentId: string, date: LocalDate, requestId: string, ignored: (ref: string) => boolean): boolean {
    for (const p of this.#occupancy.placements) {
      if (p.standby || p.request.kind === 'theory' || p.request.id === requestId || !p.request.studentIds.includes(studentId)) continue
      if (localParts(p.times.startMs, this.#calendar.tz).date === date) return true
    }
    return this.#existing.hasLessonOn(studentId, date, ignored)
  }

  #dayOrderOffset(student: EffectiveStudent | undefined, date: LocalDate, flightStartMs: number, requestId: string): number | undefined {
    if (student?.dayOrder === undefined) return undefined
    const others: Array<{ order: number | undefined; start: number }> = this.#existing.ownFlightsOn(date).map((o) => ({
      order: o.studentId ? this.#catalog.student(o.studentId)?.dayOrder : undefined,
      start: o.start,
    }))
    for (const p of this.#occupancy.placements) {
      if (p.standby || p.request.kind === 'theory' || p.request.id === requestId) continue
      if (localParts(p.times.flightStartMs, this.#calendar.tz).date !== date) continue
      const sid = p.request.studentIds[0]
      others.push({ order: sid ? this.#catalog.student(sid)?.dayOrder : undefined, start: p.times.flightStartMs })
    }
    const expected = others.filter((o) => o.order !== undefined && o.order < student.dayOrder!).length
    const actual = others.filter((o) => o.start < flightStartMs).length
    return actual - expected
  }

  #availabilityIssue(userId: string, startMs: number, endMs: number): string | undefined {
    const events = this.#snapshot.availabilities[userId]
    if (!events || events.length === 0) return undefined
    for (const e of events) {
      if (e.unavailable && overlaps(startMs, endMs, toMs(e.start), toMs(e.end))) return 'nem elérhetőnek jelölt időszak'
    }
    const available = this.#availableSpans(userId)
    if (available.length === 0) return undefined
    const inside = available.some((e) => e.start <= startMs && endMs <= e.end)
    return inside ? undefined : 'a ráérésén kívül'
  }

  readonly #availableCache = new Map<string, ReadonlyArray<{ start: number; end: number }>>()

  /** A ráérési sávok összevonva: az érintkező és átfedő sávok egy sávnak számítanak (H10). */
  #availableSpans(userId: string): ReadonlyArray<{ start: number; end: number }> {
    let spans = this.#availableCache.get(userId)
    if (spans) return spans
    const sorted = (this.#snapshot.availabilities[userId] ?? [])
      .filter((e) => !e.unavailable)
      .map((e) => ({ start: toMs(e.start), end: toMs(e.end) }))
      .sort((a, b) => a.start - b.start)
    const merged: Array<{ start: number; end: number }> = []
    for (const s of sorted) {
      const last = merged[merged.length - 1]
      if (last && s.start <= last.end) last.end = Math.max(last.end, s.end)
      else merged.push({ ...s })
    }
    spans = merged
    this.#availableCache.set(userId, spans)
    return spans
  }
}
