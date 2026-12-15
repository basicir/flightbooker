import type { Settings } from '../../src/core/config/schema'
import type { PlanInput } from '../../src/core/engine/plan'
import type { BookingRequest, ExistingBooking, Slot } from '../../src/core/model/planning'
import type { Snapshot, WeatherHour } from '../../src/core/model/snapshot'
import { WEEKDAYS } from '../../src/core/model/time'
import { addDays } from '../../src/core/time/zoned'
import { at, baseSettings, baseSnapshot, badHour, DAYS, existing, flight, goodHour, INSTRUCTOR, PLANNED_AT, rng, theory, weekWeather } from './syntheticWeek'

/**
 * Véletlen, de rögzített magú szintetikus hetek (tulajdonságteszt, aranyminta). Minden azonosító
 * kitalált. A `randomWorld` és a `wideWorld` a tulajdonságtesztből került ide változatlanul; a
 * `richWorld` a refaktor biztonsági hálójához (refaktor-terv 0.4) a motor ritkább ágait is eléri:
 * csapatok, fix és preferált időpontok, elsőbbség, éjszakai repülés, zivatar, ráérés, rögzített,
 * áthelyezendő és lemondandó igények, kiküldött foglalások, korábbi terv (újratervezés).
 */

export interface World {
  readonly snapshot: Snapshot
  readonly settings: Settings
  readonly requests: BookingRequest[]
}

export function randomWorld(seed: number): World {
  const r = rng(seed)
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
  const s = baseSettings()

  // Rossz idős időszakok
  const badDays = new Set(DAYS.filter(() => r() < 0.3))
  const weather = weekWeather((date, hour) => badDays.has(date) && hour >= 6 + Math.floor(r() * 4) && hour < 18)

  // Meglévő foglalások: más oktatók, saját foglalás, karbantartás, hosszú kiesés
  const bookings: ExistingBooking[] = []
  for (let i = 0; i < 12; i++) {
    const d = pick(DAYS.slice(0, 5))
    const h = 7 + Math.floor(r() * 8)
    const res = pick(['p1', 'p2', 'c1'])
    const kind = r()
    const start = at(d, `${String(h).padStart(2, '0')}:00`)
    const end = at(d, `${String(h + 2).padStart(2, '0')}:00`)
    if (kind < 0.5) bookings.push(existing(`x${i}`, { resourceId: res, instructorId: 'masik', start, end, flightStart: start, flightEnd: end, participantIds: [pick(['n1', 'n2', 'n3', 'zz'])] }))
    else if (kind < 0.7) bookings.push(existing(`x${i}`, { type: 'meeting', instructorId: 'oktato-1', participantIds: ['oktato-1'], start, end }))
    else if (kind < 0.85) bookings.push(existing(`x${i}`, { type: 'maintenance', resourceId: res, start: at(d, '00:00'), end: at(d, '23:00'), ...(r() < 0.5 ? { maintenanceLevel: 50 as const } : {}) }))
    else bookings.push(existing(`x${i}`, { type: 'operation', resourceId: res, start: at(DAYS[0]!, '06:00'), end: at(DAYS[4]!, '20:00') }))
  }

  // Beállítások: kevés gépóra, tiltott időszakok, szigorú napi limit, ráérések
  const settings: Settings = {
    ...s,
    aircraftHours: Object.fromEntries(Object.entries(s.aircraftHours).map(([id, e]) => [id, { ...e, hoursUntilMaintenance: 1 + Math.floor(r() * 10) }])),
    instructor: {
      ...s.instructor,
      blockedPeriods: r() < 0.5 ? [{ id: 'b', kind: 'weekly', weekday: pick(WEEKDAYS.slice(0, 5)), start: '12:00', end: '13:30' }] : [],
    },
    limits: { ...s.limits, rules: s.limits.rules.map((rule) => (rule.id === 'oktato-repult-nap' ? { ...rule, limit: 2 + Math.floor(r() * 4) } : rule)) },
    students: s.students.map((st) => ({ ...st, allowedResources: r() < 0.3 ? [{ aircraftType: 'PIPER P28A' }, { aircraftType: 'CESSNA 152' }] : [{ aircraftType: 'PIPER P28A' }], priority: 1 + Math.floor(r() * 5), ...(r() < 0.3 ? { weatherLimits: { maxCrosswindKt: 8 } } : {}) })),
  }
  const availabilities: Snapshot['availabilities'] = r() < 0.5 ? { n2: [{ start: at(DAYS[1]!, '08:00'), end: at(DAYS[1]!, '12:00'), unavailable: true }] } : {}

  const requests: BookingRequest[] = []
  const flights = 6 + Math.floor(r() * 10)
  for (let i = 0; i < flights; i++) requests.push(flight(`f${i}`, pick(['n1', 'n2', 'n3', 'n4', 'n5']), { daylightOnly: r() < 0.7 }))
  if (r() < 0.6) requests.push({ ...flight('sim', pick(['n1', 'n2'])), kind: 'simulator', daylightOnly: false })
  if (r() < 0.6) requests.push(theory('th', ['n1', 'n2', 'n3']))

  return { snapshot: baseSnapshot({ bookings, weather, availabilities }), settings, requests }
}

/**
 * Tágabb világ (Tesztelés, 1. pont): sok szabad gép, preferált gépek, elmélet és repülés
 * vegyesen, más oktatók foglalásai. Ebben jött elő a motorpróba miatti oktatói átfedés (H01).
 */
export function wideWorld(seed: number): World {
  const r = rng(seed * 7919)
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
  const s = baseSettings()
  const settings: Settings = {
    ...s,
    aircraftHours: Object.fromEntries(Object.entries(s.aircraftHours).map(([id, e]) => [id, { ...e, hoursUntilMaintenance: 6 + Math.floor(r() * 30) }])),
    students: s.students.map((st) => ({
      ...st,
      allowedResources: [{ aircraftType: 'PIPER P28A' }, { aircraftType: 'CESSNA 152' }],
      ...(r() < 0.5 ? { preferredResources: [{ aircraftId: pick(['p1', 'p2', 'c1']) }] } : {}),
      priority: 1 + Math.floor(r() * 5),
    })),
  }
  const bookings: ExistingBooking[] = []
  for (let i = 0; i < 6; i++) {
    const d = pick(DAYS.slice(0, 5))
    const h = 8 + Math.floor(r() * 6)
    const start = at(d, `${String(h).padStart(2, '0')}:00`)
    const end = at(d, `${String(h + 1).padStart(2, '0')}:30`)
    bookings.push(existing(`x${i}`, { resourceId: pick(['p1', 'p2', 'c1']), instructorId: 'masik', start, end, flightStart: start, flightEnd: end, participantIds: ['zz'] }))
  }
  const requests: BookingRequest[] = []
  const n = 8 + Math.floor(r() * 8)
  for (let i = 0; i < n; i++) requests.push(flight(`f${String(i).padStart(2, '0')}`, pick(['n1', 'n2', 'n3', 'n4', 'n5']), { durations: { briefing: 30, main: pick([45, 60, 90]), debriefing: 15 } }))
  if (r() < 0.5) requests.push(theory('th', ['n1', 'n2']))
  return { snapshot: baseSnapshot({ bookings }), settings, requests }
}

/** A `plan` bemenete döntések nélkül (a döntéseket az aranyminta-teszt útvonalai adják). */
export type RichWorld = Omit<PlanInput, 'decisions'> & { readonly requests: BookingRequest[] }

const STUDENTS = ['n1', 'n2', 'n3', 'n4', 'n5', 'n6'] as const

/** Határeset-idő: repülhető, de bizonytalan (közepes oldalszél, alacsony felhőzet, gyengébb látás). */
function marginalHour(time: string): WeatherHour {
  return { ...goodHour(time), windSpeedKt: 13, windDirectionDeg: 120, windGustKt: 19, cloudCoverLowPct: 75, visibilityM: 6000, precipitationProbabilityPct: 60 }
}
const hhmm = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

/**
 * Gazdag világ a motor ritkább ágaihoz (refaktor-terv 0.4). A mag minden döntést meghatároz; a
 * generátor csak a szintetikus alapelemekből (`syntheticWeek`) épít.
 */
export function richWorld(seed: number): RichWorld {
  const r = rng(seed * 104_729 + 17)
  const chance = (p: number): boolean => r() < p
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
  const int = (from: number, to: number): number => from + Math.floor(r() * (to - from + 1))
  const s = baseSettings()
  const workDays = DAYS.slice(0, 5)
  const slotAt = (date: string, startMin: number, lengthMin: number): { start: string; end: string } => ({ start: at(date, hhmm(startMin)), end: at(date, hhmm(startMin + lengthMin)) })

  // ---- Beállítások ----
  const students: Settings['students'] = STUDENTS.map((userId) => {
    const allowed = pick<Settings['students'][number]['allowedResources']>([
      [{ aircraftType: 'PIPER P28A' }],
      [{ aircraftType: 'PIPER P28A' }, { aircraftType: 'CESSNA 152' }],
      [{ aircraftId: 'c1' }],
      [{ aircraftType: 'PIPER P28A' }, { aircraftType: 'SIM' }],
      ...(userId === 'n6' ? [[]] : []),
    ])
    return {
      userId,
      allowedResources: allowed,
      ...(chance(0.3) ? { preferredResources: [{ aircraftId: pick(['p1', 'p2', 'c1']) }] } : {}),
      ...(chance(0.3) ? { dayOrder: int(0, 5) } : {}),
      ...(chance(0.6) ? { priority: int(1, 5) } : {}),
      ...(chance(0.2) ? { longNoFlyDays: int(3, 10) } : {}),
      ...(chance(0.25) ? { weatherLimits: { maxCrosswindKt: pick([6, 8, 12]) } } : {}),
    }
  })
  const blockedPeriods: Settings['instructor']['blockedPeriods'] = []
  if (chance(0.5)) blockedPeriods.push({ id: 'heti', kind: 'weekly', weekday: pick(WEEKDAYS.slice(0, 5)), start: pick(['10:00', '12:00']), end: pick(['12:30', '14:00']) })
  if (chance(0.3)) {
    const d = pick(workDays)
    blockedPeriods.push({ id: 'egyszer', kind: 'once', ...slotAt(d, int(8, 13) * 60, int(1, 4) * 60) })
  }
  const settings: Settings = {
    ...s,
    instructor: { ...s.instructor, blockedPeriods },
    planning: { ...s.planning, dilemmaThreshold: pick([3, 10, 25]) },
    defaults: { ...s.defaults, requestPriority: pick([1, 1, 3]), teamSwapMinutes: pick([5, 10, 15]) },
    aircraftHours: Object.fromEntries(
      Object.entries(s.aircraftHours)
        .filter(() => !chance(0.1))
        .map(([id, e]) => [id, { ...e, hoursUntilMaintenance: pick([0.5, 3, 8, 15, 40, 40]) }]),
    ),
    limits: {
      ...s.limits,
      rules: s.limits.rules.map((rule) =>
        rule.id === 'oktato-repult-nap' ? { ...rule, limit: int(3, 6), severity: chance(0.3) ? ('blocking' as const) : rule.severity } : rule,
      ),
    },
    students,
  }

  // ---- Időjárás: rossz órák, zivatar, hiányzó nap ----
  const badDays = new Set(DAYS.filter(() => chance(0.25)))
  const stormDay = chance(0.4) ? pick(workDays) : undefined
  const missingDay = chance(0.15) ? pick(DAYS.slice(3)) : undefined
  const marginalDays = new Set(DAYS.filter((d) => !badDays.has(d) && chance(0.3)))
  const weather: WeatherHour[] = weekWeather((date, hour) => badDays.has(date) && hour >= int(6, 9) && hour < int(12, 18))
    .map((h) => (marginalDays.has(h.time.slice(0, 10)) ? marginalHour(h.time) : h))
    .map((h) => (stormDay && h.time >= at(stormDay, '13:00') && h.time < at(stormDay, '17:00') ? { ...h, capeJPerKg: 1800 } : h))
    .filter((h) => !missingDay || h.time < at(missingDay, '00:00') || h.time >= at(addDays(missingDay, 1), '00:00'))
  if (chance(0.2)) weather.push(badHour(at(addDays(DAYS[6]!, 1), '00:00')))

  // ---- Igények ----
  const requests: BookingRequest[] = []
  const timingFor = (): Partial<BookingRequest> => {
    const roll = r()
    const d = pick(workDays)
    if (roll < 0.12) return { timing: { kind: 'fixed', start: at(d, pick(['08:00', '09:00', '10:30', '13:00'])) } }
    if (roll < 0.3) {
      const windows = [slotAt(d, int(8, 11) * 60, int(2, 4) * 60), ...(chance(0.4) ? [slotAt(pick(workDays), int(12, 14) * 60, 120)] : [])]
      return { timing: { kind: 'preferred', windows, ...(chance(0.4) ? { onlyWithin: true } : {}) } }
    }
    return {}
  }
  const flights = int(6, 13)
  for (let i = 0; i < flights; i++) {
    const night = chance(0.12)
    requests.push(
      flight(`f${String(i).padStart(2, '0')}`, pick(STUDENTS), {
        daylightOnly: !night,
        durations: { briefing: pick([15, 30, 45]), main: pick([45, 60, 90]), debriefing: pick([15, 30]) },
        ...(chance(0.4) ? { lectureId: `L${int(1, 6)}`, taskSelectionMode: 'manual' as const } : {}),
        ...(chance(0.35) ? { priority: int(1, 5) } : {}),
        ...(night ? {} : timingFor()),
        ...(chance(0.1) ? { origin: 'deferred' as const, deferredFromWeek: addDays(DAYS[0]!, -7) } : {}),
      }),
    )
  }
  // Közös briefing csapat: azonos feladat és időtartam, 2–4 tag (KBR-01).
  const teamCount = chance(0.45) ? (chance(0.3) ? 2 : 1) : 0
  for (let t = 0; t < teamCount; t++) {
    const size = chance(0.2) ? 4 : int(2, 3)
    for (let m = 0; m < size; m++) {
      requests.push(
        flight(`k${t}${m}`, STUDENTS[(t * 3 + m) % STUDENTS.length]!, {
          lectureId: `T${t}`,
          taskSelectionMode: 'manual',
          durations: { briefing: 45, main: 60, debriefing: 30 },
          briefingTeamId: `csapat${t}`,
          ...(chance(0.2) ? { priority: int(1, 3) } : {}),
        }),
      )
    }
  }
  if (chance(0.5)) requests.push({ ...flight('sim', pick(STUDENTS)), kind: 'simulator', daylightOnly: false, ...timingFor() })
  const theories = int(0, 3)
  for (let i = 0; i < theories; i++) {
    const members = STUDENTS.filter(() => chance(0.5))
    requests.push(
      theory(`th${i}`, members.length > 0 ? members : ['n1'], {
        durations: { briefing: 0, main: pick([60, 90, 120]), debriefing: 0 },
        ...(chance(0.4) ? { preferredClassroomId: pick(['r1', 'r2']) } : {}),
        ...(chance(0.3) ? { theoryType: pick(['groundTraining', 'extraTheory', 'meeting'] as const) } : {}),
        ...timingFor(),
      }),
    )
  }

  // ---- Meglévő foglalások ----
  const bookings: ExistingBooking[] = []
  const busy = int(4, 14)
  for (let i = 0; i < busy; i++) {
    const d = pick(workDays)
    const h = int(7, 15)
    const res = pick(['p1', 'p2', 'c1', 's1'])
    const roll = r()
    const { start, end } = slotAt(d, h * 60, int(1, 3) * 60)
    if (roll < 0.45) bookings.push(existing(`x${i}`, { resourceId: res, instructorId: 'masik', start, end, flightStart: start, flightEnd: end, participantIds: [pick([...STUDENTS, 'zz'])] }))
    else if (roll < 0.6) bookings.push(existing(`x${i}`, { type: 'meeting', instructorId: INSTRUCTOR, participantIds: [INSTRUCTOR], start, end }))
    else if (roll < 0.7) bookings.push(existing(`x${i}`, { type: 'theory', classroomId: pick(['r1', 'r2']), instructorId: 'masik', participantIds: ['zz'], start, end }))
    else if (roll < 0.8) bookings.push(existing(`x${i}`, { type: 'maintenance', resourceId: res, start: at(d, '00:00'), end: at(d, '23:00'), ...(chance(0.5) ? { maintenanceLevel: pick([50, 100] as const) } : {}) }))
    else if (roll < 0.87) bookings.push(existing(`x${i}`, { status: 'CANCELLED', resourceId: res, instructorId: INSTRUCTOR, start, end, flightStart: start, flightEnd: end, participantIds: [pick(STUDENTS)] }))
    else if (roll < 0.93) bookings.push(existing(`x${i}`, { type: 'operation', resourceId: res, start: at(d, '06:00'), end: at(addDays(d, int(0, 2)), '20:00') }))
    else
      bookings.push(
        existing(`x${i}`, {
          type: 'multiStudent',
          resourceId: res,
          instructorId: 'masik',
          start,
          end,
          flightStart: start,
          flightEnd: end,
          participantIds: ['zz', pick(STUDENTS)],
          lessons: [{ studentId: 'zz' }, { studentId: pick(STUDENTS), lectureId: 'L9' }],
        }),
      )
  }

  // ---- Saját FlightLogger-foglalások igényekhez: rögzítés, áthelyezés, lemondás, kiküldés ----
  const recorded: NonNullable<PlanInput['recorded']>[number][] = []
  const changes: NonNullable<PlanInput['changes']>[number][] = []
  const exported: Array<{ requestId: string; slot: Slot }> = []
  const ownFlights = requests.filter((q) => q.kind === 'flight' && !q.briefingTeamId && q.timing?.kind !== 'fixed')
  for (const [i, q] of ownFlights.entries()) {
    const roll = r()
    if (roll > 0.35) continue
    const d = pick(workDays)
    const startMin = int(8, 13) * 60
    const slot: Slot = {
      start: at(d, hhmm(startMin)),
      end: at(d, hhmm(startMin + q.durations.briefing + q.durations.main + q.durations.debriefing)),
      flightStart: at(d, hhmm(startMin + q.durations.briefing)),
      flightEnd: at(d, hhmm(startMin + q.durations.briefing + q.durations.main)),
      resourceId: pick(['p1', 'p2']),
    }
    const booking = existing(`fl${i}`, {
      start: slot.start,
      end: slot.end,
      flightStart: slot.flightStart!,
      flightEnd: slot.flightEnd!,
      resourceId: slot.resourceId!,
      instructorId: INSTRUCTOR,
      participantIds: [q.studentIds[0]!],
      ...(q.lectureId ? { lectureId: q.lectureId, plannedLectureName: `${q.lectureId} gyakorlat` } : {}),
    })
    const kind = r()
    if (kind < 0.3) {
      // Rögzítettnek jelölt, és a FlightLoggerben is megvan (esetleg máshol).
      bookings.push(chance(0.25) ? { ...booking, start: at(d, hhmm(startMin + 60)), end: at(d, hhmm(startMin + 60 + 135)) } : booking)
      recorded.push({ requestId: q.id, slot, at: PLANNED_AT, ...(chance(0.5) ? { bookingId: booking.id } : {}) })
    } else if (kind < 0.45) {
      // Rögzítettnek jelölt, de a foglalás még nincs meg (vagy lemondták).
      if (chance(0.4)) bookings.push({ ...booking, status: 'CANCELLED' })
      recorded.push({ requestId: q.id, slot, at: pick(['2026-11-14T08:00:00.000Z', '2026-11-15T09:30:00.000Z']) })
    } else if (kind < 0.65) {
      // Áthelyezendő (9.7).
      bookings.push(booking)
      changes.push({ kind: 'move', requestId: q.id, bookingId: booking.id })
    } else if (kind < 0.8) {
      // Lemondandó (9.7).
      bookings.push(booking)
      changes.push({ kind: 'cancel', requestId: q.id, bookingId: booking.id, ...(chance(0.5) ? { doneAt: PLANNED_AT } : {}) })
    } else if (kind < 0.9) {
      // Kiküldött új foglalás (FLI-08).
      bookings.push(booking)
      exported.push({ requestId: q.id, slot })
    } else {
      // A FlightLoggerben jelölés nélkül megvan (felismerés a feladat szerint, 9.6).
      bookings.push(booking)
    }
  }

  // ---- Ráérés, utolsó repülés, korábbi repülések ----
  const availabilities: Record<string, Array<{ start: string; end: string; unavailable: boolean }>> = {}
  for (const st of STUDENTS) {
    if (!chance(0.35)) continue
    const d = pick(workDays)
    availabilities[st] = [{ ...slotAt(d, int(7, 12) * 60, int(2, 6) * 60), unavailable: chance(0.6) }]
  }
  const lastFlightAt: Record<string, string | null> = {}
  for (const st of STUDENTS) {
    if (chance(0.1)) continue
    lastFlightAt[st] = chance(0.15) ? null : at(addDays(DAYS[0]!, -int(1, 30)), '10:00')
  }
  const instructorFlights = chance(0.4) ? [{ start: at(addDays(DAYS[0]!, -1), '09:00'), end: at(addDays(DAYS[0]!, -1), hhmm(9 * 60 + int(60, 300))), simulator: false }] : []

  const snapshot = baseSnapshot({ bookings, weather, availabilities, lastFlightAt, instructorFlights })
  const now = chance(0.15) ? at(DAYS[0]!, pick(['07:30', '11:00'])) : undefined
  return {
    snapshot: now ? { ...snapshot, generatedAt: PLANNED_AT } : snapshot,
    settings,
    requests,
    ...(recorded.length > 0 ? { recorded } : {}),
    ...(changes.length > 0 ? { changes } : {}),
    ...(exported.length > 0 ? { exported } : {}),
    ...(now || chance(0.2) ? { options: { ...(now ? { now } : {}), ...(chance(0.3) ? { stepMinutes: 30 } : {}) } } : {}),
  }
}

/**
 * Zsúfolt, de hihető hét (HJ-087): a három gépet naponta többször más oktatók viszik, az oktatónak is van már foglalása,
 * a növendékek egy része csak pár órát ér rá, és 9–13 repülést kell elhelyezni. A jó helyek így egymást zárják ki.
 */
export function crowdedWorld(seed: number): World {
  const r = rng(seed * 7907 + 3)
  const int = (a: number, b: number): number => a + Math.floor(r() * (b - a + 1))
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
  const hhmm = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
  const work = DAYS.slice(0, 5)
  const s = baseSettings()
  const students = Array.from({ length: 9 }, (_, i) => `n${i + 1}`)
  const day = { start: '08:00', end: '18:00' }
  const settings: Settings = {
    ...s,
    instructor: {
      ...s.instructor,
      workWindows: { mon: day, tue: day, wed: day, thu: day, fri: day, sat: null, sun: null },
      blockedPeriods: r() < 0.5 ? [{ id: 'b', kind: 'weekly', weekday: pick(['mon', 'tue', 'wed', 'thu', 'fri'] as const), start: '12:10', end: '13:10' }] : [],
    },
    students: students.map((userId) => ({
      userId,
      allowedResources: pick([[{ aircraftType: 'PIPER P28A' }], [{ aircraftType: 'PIPER P28A' }, { aircraftType: 'CESSNA 152' }], [{ aircraftId: 'c1' }]]),
    })),
  }
  const bookings: ExistingBooking[] = []
  for (const d of work)
    for (const resourceId of ['p1', 'p2', 'c1']) {
      let t = int(96, 130) * 5
      for (let k = int(1, 3); k > 0 && t < 15 * 60; k--) {
        const main = pick([60, 75, 90, 120])
        const times = { start: at(d, hhmm(t - 45)), end: at(d, hhmm(t + main + 30)), flightStart: at(d, hhmm(t)), flightEnd: at(d, hhmm(t + main)) }
        bookings.push(existing(`x${bookings.length}`, { resourceId, instructorId: 'masik', participantIds: ['zz'], ...times }))
        t += main + 15 + int(3, 30) * 5
      }
    }
  for (const d of work) {
    if (r() >= 0.6) continue
    const t = int(96, 170) * 5
    bookings.push(existing(`o${bookings.length}`, { type: 'meeting', instructorId: INSTRUCTOR, participantIds: [INSTRUCTOR], start: at(d, hhmm(t)), end: at(d, hhmm(t + pick([60, 90, 120, 130]))) }))
  }
  const availabilities: Record<string, Array<{ start: string; end: string; unavailable: boolean }>> = {}
  for (const id of students) {
    if (r() >= 0.7) continue
    availabilities[id] = work
      .filter(() => r() < 0.6)
      .map((d) => {
        const from = int(8, 12)
        return { start: at(d, hhmm(from * 60)), end: at(d, hhmm((from + int(4, 6)) * 60)), unavailable: false }
      })
  }
  const requests = Array.from({ length: int(9, 13) }, (_, i) => flight(`f${String(i).padStart(2, '0')}`, students[i % 9]!, { durations: { briefing: 45, main: pick([60, 60, 90]), debriefing: 30 } }))
  const lastFlightAt = Object.fromEntries(students.map((id) => [id, '2026-11-10T10:00:00.000Z']))
  return { snapshot: baseSnapshot({ bookings, availabilities, lastFlightAt }), settings, requests }
}
