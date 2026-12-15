import type { Settings } from '../config/schema'
import type { BookingRequest, HardCode, Slot } from '../model/planning'
import type { Snapshot } from '../model/snapshot'
import type { LocalDate } from '../model/time'
import { MINUTE_MS, toIso, toMs } from '../time/zoned'
import type { Evaluation, EvaluateOptions, EvaluationMode, PlanOptions, Times } from './context/types'
import { WeekCalendar } from './context/calendar'
import { Catalog } from './context/catalog'
import { WeatherView } from './context/weather'
import { ExistingBookings } from './context/existing'
import { LimitBook } from './context/limits'
import { AircraftBudget } from './context/aircraftBudget'
import { Occupancy } from './context/occupancy'
import { Evaluator } from './context/evaluate'
import { CandidateCache } from './context/candidates'
import { SlotSearch } from './context/slotSearch'

export { hoursText, shortDate } from './context/format'
export { HARD_CODE_LABELS, OBSTACLE_LABELS, HARD_CODE_SEVERITY, acceptedLimitsOf, severityOf } from './context/hardCodes'
export type { Evaluation, EvaluateOptions, EvaluationMode, ObstacleCode, Placement, PlanOptions, Times } from './context/types'

export type { HardCode }

/**
 * A tervezés kontextusa, a részei homlokzata (refaktor-terv 4.): a pillanatképből és a beállításokból előre
 * kiszámolt részek a `context/` alatt, a közös időkeret (`tz`, `nowMs`, `today`, `weekDays`, `horizonEnd`,
 * `stepMinutes`), és ami több részt fog össze: a csapatok, a standby párok és a feladatsor megadása (a jelöltek
 * gyorsítótárát is üríti), a teljes kiértékelés (`evaluate`, `reevaluate`) és az időpontok számítása (`timesAt`,
 * `timesOf…`, `slotOf`). Egy rész saját műveletét a hívó közvetlenül a részen éri el (például `ctx.occupancy.place`,
 * `ctx.catalog.resourcesFor`, `ctx.candidates.evaluate`). Minden számítás determinisztikus.
 */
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
  /** A jelöltek gyorsítótára (4.9b, H04). */
  readonly candidates: CandidateCache
  /** Helykeresés (4.9b): résekhez igazított kezdőidők, „miért nincs hely” (TRV-16). */
  readonly slots: SlotSearch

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

    this.limits = new LimitBook(snapshot, settings, this.calendar, this.catalog, this.existing.bookings)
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
    this.candidates = new CandidateCache(this.calendar, this.limits, this.occupancy, this.evaluator)
    this.slots = new SlotSearch({
      calendar: this.calendar,
      catalog: this.catalog,
      existing: this.existing,
      occupancy: this.occupancy,
      evaluator: this.evaluator,
      timesAt: (request, anchorMs, resourceId, classroomId) => this.timesAt(request, anchorMs, resourceId, classroomId),
    })
  }

  // ---------- csapatok, standby párok, feladatsor (a jelöltek gyorsítótárát is ürítik) ----------

  /**
   * A csapatok megadása a kiértékelések előtt. A csapat tagjai azonos időben kezdenek és végeznek,
   * ezért az oktató (és a gép a páron belül) egymás között nem ütközik; a tagok idejét a csapat
   * elrendezése adja, a motorpróba-igazítás nem mozdítja őket egyenként.
   */
  setTeams(teamOf: ReadonlyMap<string, string>, bookingsByTeam: ReadonlyMap<string, ReadonlySet<string>> = new Map()): void {
    this.occupancy.setTeams(teamOf, bookingsByTeam)
    this.candidates.clear()
  }

  /** A FlightLoggerben már rögzített standby elméletek foglalásai repülésenként (HJ-072): a repülésnek nem ütközések. */
  setStandbyBookings(byFlight: ReadonlyMap<string, ReadonlySet<string>>): void {
    this.occupancy.setStandbyBookings(byFlight)
    this.candidates.clear()
  }

  /** Feladatsorrend (ELS-05): növendékenként az automatikus feladatú igények sorban; `booked`: a FlightLogger-helyük. */
  setSequences(sequences: ReadonlyArray<readonly string[]>, booked: ReadonlyArray<{ readonly requestId: string; readonly slot: Slot }> = []): void {
    this.occupancy.setSequences(sequences, booked)
    this.candidates.clear()
  }

  // ---------- kiértékelés ----------

  /**
   * Egy jelölt hely teljes kiértékelése. `normal` módban kizáró sértésnél `undefined`: ilyenkor
   * az olcsó vizsgálatok után azonnal kilép, a limiteket és a karbantartást nem számolja (H04).
   */
  evaluate(request: BookingRequest, times: Times, mode: EvaluationMode, options: EvaluateOptions = {}): Evaluation | undefined {
    return this.evaluator.evaluate(request, times, mode, options, true)
  }

  /**
   * Egy elhelyezés újraértékelése a jelenlegi idejével, önmaga nélkül: a motorpróba-igazítás
   * után ebből derül ki, ütközik-e valamivel (H01). A hozzá párosított standby elmélet nem ütközés (HJ-071).
   */
  reevaluate(requestId: string): Evaluation | undefined {
    return this.occupancy.withoutPlacement(requestId, (p) => this.evaluate(p.request, p.times, 'forced'))
  }

  // ---------- időpontok ----------

  /** Időpontok egy kezdő (repülési vagy órakezdési) időpontból. */
  timesAt(request: BookingRequest, anchorMs: number, resourceId: string | undefined, classroomId: string | undefined): Times {
    const d = request.durations
    // Fix időpontnál a foglalás kezdete a megadott idő; a motorpróba a repülést tolja (Q1, H11).
    if (request.timing?.kind === 'fixed' && request.kind === 'flight' && resourceId && anchorMs === toMs(request.timing.start) + d.briefing * MINUTE_MS) {
      return this.occupancy.withRunUp(request, { startMs: toMs(request.timing.start), endMs: anchorMs + (d.main + d.debriefing) * MINUTE_MS, flightStartMs: anchorMs, flightEndMs: anchorMs + d.main * MINUTE_MS, resourceId, classroomId }, 'start')
    }
    let briefing = d.briefing
    if (request.kind === 'flight' && resourceId && this.occupancy.isFirstFlightOfDay(resourceId, anchorMs, request.id)) {
      briefing += this.catalog.resource(resourceId).engineRunUpMinutes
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
   * nem a döntéskori hosszt tartja meg. A motorpróbát az `occupancy.withRunUp` teszi hozzá.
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
    const runUp = t.resourceId ? this.catalog.resource(t.resourceId).engineRunUpMinutes : 0
    const briefing = minutes(t.flightStartMs - t.startMs)
    const same =
      minutes(t.flightEndMs - t.flightStartMs) === d.main &&
      minutes(t.endMs - t.flightEndMs) === d.debriefing &&
      (briefing === d.briefing || briefing === d.briefing + runUp)
    return same ? t : this.occupancy.withRunUp(request, this.timesOfDecision(request, slot))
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
}
