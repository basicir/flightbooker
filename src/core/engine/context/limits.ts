import type { Settings } from '../../config/schema'
import { isObserver, studentFlightSegment } from '../../model/bookingStudents'
import type { LimitRule } from '../../model/limits'
import type { BookingRequest, ExistingBooking, PlanWarning } from '../../model/planning'
import type { Snapshot } from '../../model/snapshot'
import { LimitLedger, checkLimitsWith, type LimitActivity } from '../../limits/evaluate'
import { limitMessage } from '../../limits/labels'
import { localParts, localToMs, MINUTE_MS, overlaps, toMs } from '../../time/zoned'
import type { WeekCalendar } from './calendar'
import type { Catalog } from './catalog'
import type { Reservation, Times } from './types'

/** Az oktató és a növendékek limitnaplói (LIM-01–06). */
interface LimitLedgers {
  readonly instructor: LimitLedger
  readonly students: ReadonlyMap<string, LimitLedger>
}

/** Egy tervezett foglalás a limitekhez: az igény, a tevékenysége és a növendékei. */
export interface LimitExtra {
  readonly id: string
  readonly activity: LimitActivity
  readonly studentIds: readonly string[]
}

/**
 * A limitek nyilvántartása (refaktor-terv 4.6, LIM-01–06): az oktató és a növendékek alap-tevékenységei (a
 * FlightLogger-foglalások, a korábbi repülések és a kézi korrekciók), a tervvel bővített naplók és a vállalt limitek
 * változatai (HJ-012), valamint egy jelölt hely limit-figyelmeztetései. A naplókat a kontextus minden elhelyezés-változás
 * után a `rebuild`-del frissíti.
 */
export class LimitBook {
  readonly #snapshot: Snapshot
  readonly #settings: Settings
  readonly #calendar: WeekCalendar
  readonly #catalog: Catalog
  readonly #bookings: readonly ExistingBooking[]
  /** Szabályonként a naplók, amelyekből a szabályt vállaló döntések repülései kimaradnak (HJ-012). */
  #limitVariants = new Map<string, LimitLedgers>()
  #instructorLedger: LimitLedger
  #studentLedgers: ReadonlyMap<string, LimitLedger> = new Map()
  readonly #instructorBase: LimitActivity[]
  readonly #studentBase = new Map<string, LimitActivity[]>()

  constructor(snapshot: Snapshot, settings: Settings, calendar: WeekCalendar, catalog: Catalog, bookings: readonly ExistingBooking[]) {
    this.#snapshot = snapshot
    this.#settings = settings
    this.#calendar = calendar
    this.#catalog = catalog
    this.#bookings = bookings
    this.#instructorBase = this.#buildInstructorBase()
    // Növendék: a foglalás szolgálati idő (TM II.6.4); a múltbeli repült idő a repülésekből jön. A repülések lista csak
    // a kulcs gazdájának repüléseit tartalmazza (HJ-025): a múltbeli foglalás repült ideje csak akkor marad ki, ha a
    // listában van vele átfedő repülés (különben más oktatóval repült, vagy még nincs elkönyvelve, és a foglalás adja).
    const loggedFlights = new Map(Object.entries(snapshot.studentFlights ?? {}).map(([id, flights]) => [id, flights.map((f) => [toMs(f.start), toMs(f.end)] as const)]))
    for (const b of this.#bookings) {
      for (const id of b.participantIds) {
        const list = this.#studentBase.get(id) ?? []
        const a = this.#activityOfBooking(b, true, id)
        const logged = a.startMs < this.#calendar.nowMs && (loggedFlights.get(id) ?? []).some(([s, e]) => e > s && overlaps(s, e, a.startMs, a.endMs))
        list.push(logged ? { ...a, flightMinutes: 0 } : a)
        this.#studentBase.set(id, list)
      }
    }
    for (const [id, flights] of Object.entries(snapshot.studentFlights ?? {})) {
      const list = this.#studentBase.get(id) ?? []
      for (const f of flights) {
        const s = toMs(f.start)
        const e = toMs(f.end)
        if (s >= this.#calendar.nowMs || !(e > s)) continue
        list.push({ date: localParts(s, this.#calendar.tz).date, startMs: s, endMs: e, flightMinutes: (e - s) / MINUTE_MS, simulator: f.simulator, task: false, duty: false })
      }
      this.#studentBase.set(id, list)
    }
    this.#instructorLedger = new LimitLedger(this.#instructorBase)
    // A növendékek limitje az első elhelyezés előtt is a FlightLogger-foglalásokkal és a korábbi
    // repülésekkel számol (LIM-03, LIM-06); a `rebuild` ugyanezt bővíti a tervezettekkel.
    this.#studentLedgers = new Map([...this.#studentBase].map(([id, list]) => [id, new LimitLedger(list)]))
  }

  #bookingIsSimulator(b: ExistingBooking): boolean {
    return b.resourceId !== undefined && this.#catalog.resourceKind(b.resourceId) === 'simulator'
  }

  /**
   * Egy FlightLogger-foglalás a limitekhez. Az oktatónál (`studentId` nélkül) a teljes repülési
   * ablak repült idő. A növendéknél a saját szakasza: a többnövendékes foglalásban a növendékek
   * egymás után repülnek (KBR-10), a megfigyelő pedig nem repül, neki csak szolgálati idő.
   */
  #activityOfBooking(b: ExistingBooking, duty: boolean, studentId?: string): LimitActivity {
    const start = toMs(b.start)
    const fs = b.flightStart ? toMs(b.flightStart) : undefined
    const fe = b.flightEnd ? toMs(b.flightEnd) : undefined
    const isFlight = fs !== undefined && fe !== undefined && b.resourceId !== undefined && (studentId === undefined || !isObserver(b, studentId))
    const segment = isFlight && studentId !== undefined && b.type === 'multiStudent' ? studentFlightSegment(b, studentId) : undefined
    return {
      date: localParts(start, this.#calendar.tz).date,
      startMs: start,
      endMs: toMs(b.end),
      flightMinutes: isFlight ? ((segment?.end ?? fe) - (segment?.start ?? fs)) / MINUTE_MS : 0,
      simulator: this.#bookingIsSimulator(b),
      task: isFlight,
      duty,
    }
  }

  #buildInstructorBase(): LimitActivity[] {
    const me = this.#snapshot.instructorId
    const list: LimitActivity[] = []
    // Múltbeli repült idő: a repülésekből (block time) és a kézi korrekciókból (8.3, K37).
    for (const f of this.#snapshot.instructorFlights) {
      const s = toMs(f.start)
      const e = toMs(f.end)
      list.push({ date: localParts(s, this.#calendar.tz).date, startMs: s, endMs: e, flightMinutes: (e - s) / MINUTE_MS, simulator: f.simulator, task: true, duty: false })
    }
    for (const m of this.#settings.limits.manualFlightTime) {
      const s = localToMs(m.date, 12 * 60, this.#calendar.tz)
      list.push({ date: m.date, startMs: s, endMs: s, flightMinutes: m.minutes, simulator: m.simulator, task: false, duty: false })
    }
    // Foglalások: szolgálati idő mindig; repült idő csak a jövőbelieknél (a múlt a repülésekből jön).
    // A múltbeli foglalás feladatként sem számít, ha a repülése már a repülések között van (HJ-040).
    const logged = this.#snapshot.instructorFlights.map((f) => [toMs(f.start), toMs(f.end)] as const)
    for (const b of this.#bookings) {
      if (b.instructorId !== me && !b.participantIds.includes(me)) continue
      const a = this.#activityOfBooking(b, true)
      if (a.startMs >= this.#calendar.nowMs) {
        list.push(a)
        continue
      }
      const counted = a.task && logged.some(([s, e]) => e > s && overlaps(s, e, a.startMs, a.endMs))
      list.push({ ...a, flightMinutes: 0, ...(counted ? { task: false } : {}) })
    }
    return list
  }

  /**
   * A naplók újraépítése a tervezett foglalásokkal (`extras`, a kontextus elhelyezései és beszámított lefoglalásai), és
   * a vállalt limitek változatai a vállalt figyelmeztetéses döntésekből (`reserved`, HJ-012).
   */
  rebuild(extras: readonly LimitExtra[], reserved: readonly Reservation[]): void {
    const ledgers = (skip: ReadonlySet<string>): LimitLedgers => {
      const instructorExtra: LimitActivity[] = []
      const studentExtra = new Map<string, LimitActivity[]>()
      for (const x of extras) {
        if (skip.has(x.id)) continue
        instructorExtra.push({ ...x.activity, duty: true })
        for (const id of x.studentIds) {
          const list = studentExtra.get(id) ?? []
          list.push(x.activity)
          studentExtra.set(id, list)
        }
      }
      const students = new Map<string, LimitLedger>()
      for (const id of new Set([...this.#studentBase.keys(), ...studentExtra.keys()])) students.set(id, new LimitLedger([...(this.#studentBase.get(id) ?? []), ...(studentExtra.get(id) ?? [])]))
      return { instructor: new LimitLedger([...this.#instructorBase, ...instructorExtra]), students }
    }
    const main = ledgers(new Set())
    this.#instructorLedger = main.instructor
    this.#studentLedgers = main.students
    // A vállalt limitben a vállalt repülés a vállaláskori tervvel együtt értendő: abban a szabályban kimarad (HJ-012).
    const exemptByRule = new Map<string, Set<string>>()
    for (const p of reserved) {
      if (!p.counted || p.exemptLimits === 'all') continue
      for (const rule of p.exemptLimits) exemptByRule.set(rule, (exemptByRule.get(rule) ?? new Set()).add(p.request.id))
    }
    this.#limitVariants = new Map()
    const byKey = new Map<string, LimitLedgers>()
    for (const [rule, ids] of exemptByRule) {
      const key = [...ids].sort().join('|')
      let variant = byKey.get(key)
      if (!variant) {
        variant = ledgers(ids)
        byKey.set(key, variant)
      }
      this.#limitVariants.set(rule, variant)
    }
  }

  activityOf(request: BookingRequest, t: Times): LimitActivity {
    const isTask = request.kind !== 'theory'
    return {
      date: localParts(t.startMs, this.#calendar.tz).date,
      startMs: t.startMs,
      endMs: t.endMs,
      flightMinutes: isTask ? (t.flightEndMs - t.flightStartMs) / MINUTE_MS : 0,
      simulator: request.kind === 'simulator',
      task: isTask,
      duty: true,
    }
  }

  /** A limit-figyelmeztetések (LIM-01–06): túllépés csak jóváhagyással. */
  warnings(request: BookingRequest, t: Times): { warnings: PlanWarning[]; exceeded: boolean } {
    const warnings: PlanWarning[] = []
    let exceeded = false
    const activity = this.activityOf(request, t)
    const report = (rules: readonly LimitRule[], c: { ruleId: string; value: number; limit: number; status: 'ok' | 'approach' | 'exceeded' }): void => {
      const rule = rules.find((r) => r.id === c.ruleId)
      warnings.push({ kind: c.status === 'exceeded' ? 'limitExceeded' : 'limitApproach', message: limitMessage(rule, c.ruleId, c.value, c.limit, c.status), requestId: request.id, ruleId: c.ruleId })
      if (c.status === 'exceeded') exceeded = true
    }
    // A vállalt limitek szabályai a saját naplójukkal (HJ-012); szabályonként, hogy a sorrend megmaradjon.
    const check = (rules: readonly LimitRule[], subject: 'instructor' | 'student', ledgerOf: (l: LimitLedgers) => LimitLedger | undefined, fallback: LimitLedger): void => {
      if (this.#limitVariants.size === 0) {
        for (const c of checkLimitsWith(rules, subject, fallback, activity, this.#calendar.horizonEnd)) report(rules, c)
        return
      }
      for (const rule of rules) {
        const variant = this.#limitVariants.get(rule.id)
        const ledger = (variant ? ledgerOf(variant) : undefined) ?? fallback
        for (const c of checkLimitsWith([rule], subject, ledger, activity, this.#calendar.horizonEnd)) report(rules, c)
      }
    }
    check(this.#settings.limits.rules, 'instructor', (l) => l.instructor, this.#instructorLedger)
    for (const id of request.studentIds) {
      check(this.#catalog.studentRules(id), 'student', (l) => l.students.get(id) ?? new LimitLedger([]), this.#studentLedgers.get(id) ?? new LimitLedger([]))
    }
    return { warnings, exceeded }
  }
}
