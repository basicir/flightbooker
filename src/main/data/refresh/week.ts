import type { DataBundle } from '../../../core/model/dataBundle'
import type { FlownActivity, Snapshot } from '../../../core/model/snapshot'
import { mergeCatalog, type LectureInfo, type StudentProgress, type TrainingRecord } from '../../../core/progress/lectures'
import { briefingLookup, resolveProgress, syllabusLectures, type Syllabus } from '../../../core/progress/syllabus'
import { DAY_MS } from '../../../core/time/zoned'
import type { Booking } from '../../net/flightLogger/types'
import { lastFlights, lecturesFromBookings, lecturesFromTrainings, studentFlightsFrom, trainingRecordsByStudent } from '../mapping'
import type { RefreshContext } from './context'
import type { Directory } from './directory'
import type { HistoryCache } from './history'
import type { Outcome } from './parts'
import type { RefreshParts } from './start'

/**
 * A heti adat összerakásának szakaszai (refaktor-terv 6.3). Mind szinkron: a részeket a `refreshLive` várja be, a
 * régi sorrendben, és az eredményüket adja át. A nem végzetes hibák a bevárás sorrendjében kerülnek az `errors`-ba.
 */

type AvailabilityOutcome = Awaited<RefreshParts['availability'][number]>
type ProgressOutcome = Awaited<NonNullable<RefreshParts['progress']>>
type FlightsOutcome = Awaited<NonNullable<RefreshParts['flights']>>
type WeatherOutcome = Awaited<NonNullable<RefreshParts['weather']>>

/** A ráérések személyenként; a hibákból csak az első kerül a listába. */
export function collectAvailabilities(outcomes: readonly AvailabilityOutcome[], errors: string[]): Record<string, Snapshot['availabilities'][string]> {
  const availabilities: Record<string, Snapshot['availabilities'][string]> = {}
  let availabilityError: string | undefined
  for (const outcome of outcomes) {
    if (outcome.ok) availabilities[outcome.value[0]] = outcome.value[1]
    else availabilityError ??= outcome.error
  }
  if (availabilityError) errors.push(availabilityError)
  return availabilities
}

/** A feladatkatalógus forrásai: a foglalások tervezett feladatai és a letöltött katalógus. */
export function catalogSourcesFrom(rawBookings: Booking[], catalogOutcome: Outcome<readonly LectureInfo[]>, errors: string[]): LectureInfo[][] {
  const catalogSources: LectureInfo[][] = [lecturesFromBookings(rawBookings)]
  if (catalogOutcome.ok) catalogSources.push([...catalogOutcome.value])
  else errors.push(catalogOutcome.error)
  return catalogSources
}

/** A növendékek adatai a haladásból: feladatok, haladás, elkönyvelések, utolsó és múltbeli repülések. */
export interface StudentData {
  readonly lectures: Record<string, LectureInfo>
  readonly progress: Record<string, StudentProgress>
  readonly records: Record<string, TrainingRecord[]>
  readonly lastFlightAt: Record<string, string | null>
  readonly studentFlights: Record<string, FlownActivity[]> | undefined
  /** A haladás előzmény-bejegyzése, ha lejött (a gyorsítótárba kerül). */
  readonly trainings: HistoryCache['trainings']
}

export function studentsFrom(ctx: RefreshContext, catalogSources: LectureInfo[][], syllabi: readonly Syllabus[], progressOutcome: ProgressOutcome | undefined): StudentData {
  const { settings, assigned, nowMs, errors } = ctx
  let lastFlightAt: Record<string, string | null> = {}
  let apiLectures: Record<string, LectureInfo> = mergeCatalog(...catalogSources)
  let records: Record<string, TrainingRecord[]> = {}
  let studentFlights: Record<string, FlownActivity[]> | undefined
  let trainingsEntry: HistoryCache['trainings']
  if (progressOutcome) {
    const outcome = progressOutcome
    if (outcome.ok) {
      trainingsEntry = outcome.value.entry
      // A gyorsítótárban a korábbi növendékek elkönyvelései is lehetnek: csak a hozzárendeltek kellenek.
      const assignedSet = new Set(assigned)
      const trainings = outcome.value.entry.items.filter((t) => !t.student || assignedSet.has(t.student.id))
      lastFlightAt = lastFlights(trainings, assigned)
      apiLectures = mergeCatalog(lecturesFromTrainings(trainings), ...catalogSources)
      records = trainingRecordsByStudent(trainings)
      studentFlights = studentFlightsFrom(trainings, assigned, nowMs - 366 * DAY_MS)
    } else errors.push(outcome.error)
  }
  // A feladatsorok feladatai a katalógusba; a briefing/debriefing az API-ból, ha ismert.
  const briefing = briefingLookup(Object.values(apiLectures), { briefing: settings.defaults.briefingMinutes, debriefing: settings.defaults.debriefingMinutes })
  const lectures: Record<string, LectureInfo> = { ...apiLectures, ...Object.fromEntries(syllabi.flatMap((s) => syllabusLectures(s, briefing)).map((l) => [l.id, l])) }
  const progress: Record<string, StudentProgress> = {}
  for (const id of assigned) {
    const chosen = settings.students.find((s) => s.userId === id)?.syllabusId
    progress[id] = resolveProgress(records[id] ?? [], apiLectures, lectures, syllabi, chosen)
  }
  return { lectures, progress, records, lastFlightAt, studentFlights, trainings: trainingsEntry }
}

/** Az oktató saját repülései a limitekhez (block time; a szimulátor a beállítások szerint). */
export function instructorFlightsFrom(ctx: RefreshContext, fleet: Directory['fleet'], flightsOutcome: FlightsOutcome): FlownActivity[] {
  const { settings, errors } = ctx
  const simulatorIds = new Set(fleet.filter((a) => (settings.resources[a.id]?.kind ?? (a.aircraftClass === 'SIMULATOR' ? 'simulator' : 'aircraft')) === 'simulator').map((a) => a.id))
  let instructorFlights: FlownActivity[] = []
  if (flightsOutcome.ok) instructorFlights = flightsOutcome.value.items.map((f) => ({ start: f.offBlock, end: f.onBlock, simulator: f.aircraft ? simulatorIds.has(f.aircraft.id) : false }))
  else errors.push(flightsOutcome.error)
  return instructorFlights
}

export interface WeekWeather {
  readonly weather: Snapshot['weather']
  readonly daylight: Snapshot['daylight']
  readonly weatherSource: Snapshot['weatherSource']
}

/** A tervezés időjárása; repülőtér nélkül (nincs rész) hibaként jelzi. */
export function weatherFrom(weatherOutcome: WeatherOutcome | undefined, errors: string[]): WeekWeather {
  let weather: Snapshot['weather'] = []
  let daylight: Snapshot['daylight'] = {}
  let weatherSource: Snapshot['weatherSource']
  if (weatherOutcome) {
    const outcome = weatherOutcome
    if (outcome.ok) {
      weather = outcome.value.hours
      daylight = outcome.value.daylight
      weatherSource = {
        kind: 'blend',
        models: outcome.value.models,
        measuredHours: outcome.value.skill.measuredHours,
        ...(outcome.value.staleModels.length > 0 ? { staleModels: outcome.value.staleModels } : {}),
      }
      if (outcome.value.skill.error) errors.push(`Időjárás – modellpontosság: ${outcome.value.skill.error}`)
    } else errors.push(outcome.error)
  } else {
    errors.push('Időjárás: nincs megadva a repülőtér.')
  }
  return { weather, daylight, weatherSource }
}

type SyllabusLoad = NonNullable<RefreshContext['deps']['syllabi']>

/** Első beállítás: csak a névjegyzék, üres heti adattal. */
export function directoryBundle(ctx: RefreshContext, instructorId: string, directory: Directory, syllabusLoad: SyllabusLoad): DataBundle {
  const { weekStart, tz, errors } = ctx
  const { now } = ctx.deps
  const { fleet, classroomIds, classroomNames, people, classes } = directory
  return {
    source: 'live',
    fetchedAt: now.toISOString(),
    snapshot: { generatedAt: now.toISOString(), weekStart, timezone: tz, instructorId, fleet, classroomIds, bookings: [], availabilities: {}, lastFlightAt: {}, instructorFlights: [], weather: [], daylight: {} },
    directory: { people, classrooms: classroomNames, lectures: {}, classes },
    progress: {},
    syllabi: syllabusLoad.syllabi,
    syllabusErrors: [...syllabusLoad.errors],
    trainingRecords: {},
    errors,
  }
}

/** A hét adatai a csomaghoz (a szakaszok eredménye). */
export interface WeekData {
  readonly bookings: Snapshot['bookings']
  readonly availabilities: Snapshot['availabilities']
  readonly students: StudentData
  readonly instructorFlights: FlownActivity[]
  readonly weather: WeekWeather
  readonly syllabusLoad: SyllabusLoad
}

export function weekBundle(ctx: RefreshContext, instructorId: string, directory: Directory, week: WeekData): DataBundle {
  const { weekStart, tz, errors } = ctx
  const { now } = ctx.deps
  const { fleet, classroomIds, classroomNames, people, classes } = directory
  const { bookings, availabilities, instructorFlights, syllabusLoad } = week
  const { lectures, progress, records, lastFlightAt, studentFlights } = week.students
  const { weather, daylight, weatherSource } = week.weather
  const syllabi = syllabusLoad.syllabi
  return {
    source: 'live',
    fetchedAt: now.toISOString(),
    snapshot: {
      generatedAt: now.toISOString(),
      weekStart,
      timezone: tz,
      instructorId,
      fleet,
      classroomIds,
      bookings,
      availabilities,
      lastFlightAt,
      instructorFlights,
      ...(studentFlights ? { studentFlights } : {}),
      weather,
      ...(weatherSource ? { weatherSource } : {}),
      daylight,
    },
    directory: { people, classrooms: classroomNames, lectures, classes },
    progress,
    syllabi,
    syllabusErrors: [...syllabusLoad.errors],
    trainingRecords: records,
    errors,
  }
}
