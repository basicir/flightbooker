import { bookingStudentIds, flyingParticipantIds, studentFlightSegment } from '../../model/bookingStudents'
import type { ExistingBooking } from '../../model/planning'
import type { Snapshot } from '../../model/snapshot'
import type { LocalDate } from '../../model/time'
import { HOUR_MS, localParts, MINUTE_MS, toMs } from '../../time/zoned'
import type { UsageInterval } from '../maintenance'
import type { WeekCalendar } from './calendar'
import type { Catalog } from './catalog'
import type { Interval } from './types'

/** Hosszú (12 óránál hosszabb) foglalás: kiesést jelez, kizáró (7.2, felderítés). */
const LONG_BOOKING_MS = 12 * HOUR_MS

/**
 * A FlightLoggerben már meglévő foglalások nyilvántartása (refaktor-terv 4.5): a nem lemondott foglalások, az ütközési
 * intervallumaik (oktató, növendék, gép, terem), és indexek, hogy a kiértékelés ne járja be minden jelöltnél az
 * összeset. A pillanatképből egyszer épül fel, utána nem változik.
 */
export class ExistingBookings {
  /** A nem lemondott foglalások. */
  readonly bookings: readonly ExistingBooking[]
  readonly #snapshot: Snapshot
  readonly #calendar: WeekCalendar
  readonly #catalog: Catalog
  /** Ütközési intervallumok kulcsonként (`instr`, `stu:<id>`, `res:<id>`, `room:<id>`). */
  readonly #intervals = new Map<string, Interval[]>()
  /** Gépenként és naponként a repülések kezdete. */
  readonly #flightStartsByResourceDay = new Map<string, number[]>()
  /** Gépenként a foglalt repülések és a rögzített karbantartások (gépóra-keret, SZB-06). */
  readonly #usageByResource = new Map<string, UsageInterval[]>()
  /** A `#usageByResource` repülései közül az oktató saját foglalásai (SZB-20). */
  readonly #ownUsageRefs = new Set<string>()
  /** Növendékenként a jövőbeli repülések kezdete (sürgősség). */
  readonly #futureFlightsByStudent = new Map<string, number[]>()
  /** Növendékenként és naponként a repülés- és szimulátorfoglalások (növendék napi elosztása). */
  readonly #lessonsByStudentDay = new Map<string, Array<{ readonly ref: string }>>()
  /** Az oktató saját repülései naponként (időbeli sorrend). */
  readonly #ownFlightsByDay = new Map<LocalDate, Array<{ studentId: string | undefined; start: number }>>()

  constructor(snapshot: Snapshot, calendar: WeekCalendar, catalog: Catalog) {
    this.#snapshot = snapshot
    this.#calendar = calendar
    this.#catalog = catalog
    this.bookings = snapshot.bookings.filter((b) => b.status !== 'CANCELLED')
    for (const b of this.bookings) this.#indexExisting(b)
    this.#buildIndexes()
  }

  /** Ütközési intervallumok kulcsonként (`instr`, `stu:<id>`, `res:<id>`, `room:<id>`). */
  get intervals(): ReadonlyMap<string, Interval[]> {
    return this.#intervals
  }

  /** A gép repüléseinek kezdete a napon. */
  flightStartsOn(resourceId: string, date: LocalDate): readonly number[] {
    return this.#flightStartsByResourceDay.get(`${resourceId}|${date}`) ?? []
  }

  /** A gép keretét fogyasztó repülések és a rögzített karbantartások (SZB-06). */
  usageOf(resourceId: string): readonly UsageInterval[] {
    return this.#usageByResource.get(resourceId) ?? []
  }

  /** Az oktató saját foglalása-e a keret tétele (SZB-20). */
  isOwnUsageRef(ref: string): boolean {
    return this.#ownUsageRefs.has(ref)
  }

  /** A növendék jövőbeli repüléseinek kezdete (sürgősség). */
  futureFlightsOf(studentId: string): readonly number[] {
    return this.#futureFlightsByStudent.get(studentId) ?? []
  }

  /**
   * Van-e a növendéknek a napon repülés- vagy szimulátorfoglalása (bármelyik oktatóval; növendék napi elosztása).
   * `ignored`: a foglalás nem számít (például az igény saját, áthelyezett foglalása).
   */
  hasLessonOn(studentId: string, date: LocalDate, ignored: (ref: string) => boolean): boolean {
    return (this.#lessonsByStudentDay.get(`${studentId}|${date}`) ?? []).some((l) => !ignored(l.ref))
  }

  /** Az oktató saját repülései a napon (időbeli sorrend). */
  ownFlightsOn(date: LocalDate): ReadonlyArray<{ readonly studentId: string | undefined; readonly start: number }> {
    return this.#ownFlightsByDay.get(date) ?? []
  }

  /** Az oktató saját foglalása: ő az oktatója, vagy résztvevője. */
  #isOwnBooking(b: ExistingBooking): boolean {
    return b.instructorId === this.#snapshot.instructorId || b.participantIds.includes(this.#snapshot.instructorId)
  }

  #indexExisting(b: ExistingBooking): void {
    const start = toMs(b.start)
    const end = toMs(b.end)
    const long = end - start > LONG_BOOKING_MS
    const add = (key: string, iv: Interval): void => {
      const list = this.#intervals.get(key) ?? []
      list.push(iv)
      this.#intervals.set(key, list)
    }
    if (b.resourceId) {
      const fs = b.flightStart ? toMs(b.flightStart) : start
      const fe = b.flightEnd ? toMs(b.flightEnd) : end
      const turnaround = this.#catalog.resource(b.resourceId).turnaroundMinutes * MINUTE_MS
      const hard = long || b.type === 'maintenance' || b.type === 'operation'
      add(`res:${b.resourceId}`, { start: fs, end: fe + turnaround, hard, ref: b.id })
    }
    if (this.#isOwnBooking(b)) add('instr', { start, end, hard: long, ref: b.id })
    for (const id of b.participantIds) add(`stu:${id}`, { start, end, hard: long, ref: b.id })
    if (b.classroomId) add(`room:${b.classroomId}`, { start, end, hard: true, ref: b.id })
  }

  #buildIndexes(): void {
    const push = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
      const list = map.get(key)
      if (list) list.push(value)
      else map.set(key, [value])
    }
    for (const b of this.bookings) {
      // Csak a fajtás (50, 100, 200 órás) karbantartás indítja újra a keretet (Q8, A9); a javítás nem.
      if (b.resourceId && b.type === 'maintenance' && b.maintenanceLevel !== undefined) push(this.#usageByResource, b.resourceId, { start: toMs(b.start), end: toMs(b.end), kind: 'maintenance', ref: `b:${b.id}` })
      if (!b.flightStart) continue
      const fs = toMs(b.flightStart)
      const date = localParts(fs, this.#calendar.tz).date
      if (b.resourceId) {
        push(this.#flightStartsByResourceDay, `${b.resourceId}|${date}`, fs)
        // A gép kiesése (hosszú operációs foglalás, 7.2) nem repülés, a keretet nem fogyasztja (HJ-004): a FlightLogger
        // minden gépfoglaláshoz ad repülési időt, itt a foglalás teljes idejét. A rövid operációs repülés beszámít.
        const outage = b.type === 'operation' && toMs(b.end) - toMs(b.start) > LONG_BOOKING_MS
        if (b.flightEnd && b.type !== 'maintenance' && !outage) {
          push(this.#usageByResource, b.resourceId, { start: fs, end: toMs(b.flightEnd), kind: 'flight', ref: `b:${b.id}` })
          if (this.#isOwnBooking(b)) this.#ownUsageRefs.add(`b:${b.id}`)
        }
        if (fs >= this.#calendar.nowMs && this.#catalog.resourceKind(b.resourceId) === 'aircraft') {
          // A megfigyelő nem repül; a többnövendékes foglalásban mindenki a saját szakaszában (KBR-10).
          for (const id of flyingParticipantIds(b)) push(this.#futureFlightsByStudent, id, studentFlightSegment(b, id)?.start ?? fs)
        }
      }
      if (b.resourceId) for (const id of bookingStudentIds(b) ?? []) push(this.#lessonsByStudentDay, `${id}|${date}`, { ref: b.id })
      if (b.instructorId === this.#snapshot.instructorId) {
        const students = bookingStudentIds(b) ?? []
        if (students.length === 0) push(this.#ownFlightsByDay, date, { studentId: flyingParticipantIds(b)[0], start: fs })
        for (const id of students) push(this.#ownFlightsByDay, date, { studentId: id, start: studentFlightSegment(b, id)?.start ?? fs })
      }
    }
  }
}
