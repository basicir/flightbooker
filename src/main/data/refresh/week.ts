import type { DataBundle } from '../../../core/model/dataBundle'
import type { FlownActivity, Snapshot } from '../../../core/model/snapshot'
import { mergeCatalog, type LectureInfo, type StudentProgress, type TrainingRecord } from '../../../core/progress/lectures'
import { briefingLookup, resolveProgress, syllabusLectures, type Syllabus } from '../../../core/progress/syllabus'
import { DAY_MS, localParts } from '../../../core/time/zoned'
import type { Booking, Flight, ProgressTraining } from '../../net/flightLogger/types'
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

export interface CollectedAvailabilities {
  readonly availabilities: Record<string, Snapshot['availabilities'][string]>
  /** Akiknek a ráérése nem jött le (HJ-076), a lekérés sorrendjében. */
  readonly failed: string[]
}

/**
 * A ráérések személyenként (`ids`: a részek sorrendjében). Minden hibás ráérés külön sort kap a hibalistában, a személy
 * nevével (HJ-076), és a pillanatkép is jelöli: a motor szabadnak veszi, de nem „nincs megadva”-ként figyelmeztet.
 */
export function collectAvailabilities(outcomes: readonly AvailabilityOutcome[], ids: readonly string[], directory: Directory, instructorId: string, errors: string[]): CollectedAvailabilities {
  const availabilities: Record<string, Snapshot['availabilities'][string]> = {}
  const failed: string[] = []
  outcomes.forEach((outcome, i) => {
    if (outcome.ok) {
      availabilities[outcome.value[0]] = outcome.value[1]
      return
    }
    const id = ids[i]!
    failed.push(id)
    const who = directory.people[id]?.name ?? (id === instructorId ? 'oktató' : 'növendék')
    errors.push(`Ráérések – ${who}: ${outcome.reason} – a ráérése nem jött le, a motor szabadnak veszi.`)
  })
  return { availabilities, failed }
}

/** A feladatkatalógus forrásai: a foglalások tervezett feladatai és a letöltött katalógus. */
export function catalogSourcesFrom(rawBookings: Booking[], catalogOutcome: Outcome<readonly LectureInfo[]>, errors: string[]): LectureInfo[][] {
  const catalogSources: LectureInfo[][] = [lecturesFromBookings(rawBookings)]
  if (catalogOutcome.ok) catalogSources.push([...catalogOutcome.value])
  else errors.push(catalogOutcome.error)
  return catalogSources
}

/** Egy rész legutóbbi sikeres letöltése az előzmény-gyorsítótárból (a letöltés ideje és az elemek). */
export interface LastDownload<T> {
  readonly fetchedAt: string
  readonly items: readonly T[]
}

/** A haladás legutóbbi sikeres letöltése, ha minden hozzárendelt növendéket lefed (új növendéknek nincs benne semmi). */
export function lastTrainingsFrom(cache: HistoryCache | undefined, assigned: readonly string[]): LastDownload<ProgressTraining> | undefined {
  const trainings = cache?.trainings
  return trainings && assigned.every((id) => trainings.userIds.includes(id)) ? trainings : undefined
}

/** A saját repülések legutóbbi sikeres letöltése, a letöltéssel azonos egyéves ablakra szűrve. */
export function lastFlightsFrom(cache: HistoryCache | undefined, fromMs: number): LastDownload<Flight> | undefined {
  const flights = cache?.flights
  return flights ? { fetchedAt: flights.fetchedAt, items: flights.items.filter((f) => Date.parse(f.offBlock) >= fromMs) } : undefined
}

/** Helyi idő a hibaüzenethez: „2026-11-16 08:05”. */
function localStamp(iso: string, tz: string): string {
  const { date, minutes } = localParts(Date.parse(iso), tz)
  return `${date} ${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

/**
 * HJ-074, HJ-075: a le nem töltött haladás vagy saját repülés nem üres adat – a motor a feladatsor elejéről, illetve nulla
 * múltbeli repült idővel tervezne. Hibánál a legutóbbi sikeres letöltés lép a helyére, és a hibalista megmondja, melyik
 * időpont adatával számol a tervezés. Ha ilyen nincs, a frissítés meghiúsul, mint a foglalásoknál (HJ-003): a felületen
 * a korábbi adat marad, és hiányos csomag a gyorsítótárba sem kerül.
 */
function lastDownloadInstead<T>(ctx: RefreshContext, error: string, last: LastDownload<T> | undefined): readonly T[] {
  if (!last) throw new Error(error)
  ctx.errors.push(`${error} – a tervezés a legutóbbi sikeres letöltés (${localStamp(last.fetchedAt, ctx.tz)}) adatával számol.`)
  return last.items
}

/** A növendékek adatai a haladásból: feladatok, haladás, elkönyvelések, utolsó és múltbeli repülések. */
export interface StudentData {
  readonly lectures: Record<string, LectureInfo>
  readonly progress: Record<string, StudentProgress>
  readonly records: Record<string, TrainingRecord[]>
  readonly lastFlightAt: Record<string, string | null>
  readonly studentFlights: Record<string, FlownActivity[]> | undefined
}

export function studentsFrom(
  ctx: RefreshContext,
  catalogSources: LectureInfo[][],
  syllabi: readonly Syllabus[],
  progressOutcome: ProgressOutcome | undefined,
  lastTrainings: LastDownload<ProgressTraining> | undefined,
): StudentData {
  const { settings, assigned, nowMs } = ctx
  let lastFlightAt: Record<string, string | null> = {}
  let apiLectures: Record<string, LectureInfo> = mergeCatalog(...catalogSources)
  let records: Record<string, TrainingRecord[]> = {}
  let studentFlights: Record<string, FlownActivity[]> | undefined
  if (progressOutcome) {
    const outcome = progressOutcome
    const items = outcome.ok ? outcome.value.entry.items : lastDownloadInstead(ctx, outcome.error, lastTrainings)
    // A gyorsítótárban a korábbi növendékek elkönyvelései is lehetnek: csak a hozzárendeltek kellenek.
    const assignedSet = new Set(assigned)
    const trainings = items.filter((t) => !t.student || assignedSet.has(t.student.id))
    lastFlightAt = lastFlights(trainings, assigned)
    apiLectures = mergeCatalog(lecturesFromTrainings(trainings), ...catalogSources)
    records = trainingRecordsByStudent(trainings)
    studentFlights = studentFlightsFrom(trainings, assigned, nowMs - 366 * DAY_MS)
  }
  // A feladatsorok feladatai a katalógusba; a briefing/debriefing az API-ból, ha ismert.
  const briefing = briefingLookup(Object.values(apiLectures), { briefing: settings.defaults.briefingMinutes, debriefing: settings.defaults.debriefingMinutes })
  const lectures: Record<string, LectureInfo> = { ...apiLectures, ...Object.fromEntries(syllabi.flatMap((s) => syllabusLectures(s, briefing)).map((l) => [l.id, l])) }
  const progress: Record<string, StudentProgress> = {}
  for (const id of assigned) {
    const chosen = settings.students.find((s) => s.userId === id)?.syllabusId
    progress[id] = resolveProgress(records[id] ?? [], apiLectures, lectures, syllabi, chosen)
  }
  return { lectures, progress, records, lastFlightAt, studentFlights }
}

/** Az oktató saját repülései a limitekhez (block time; a szimulátor a beállítások szerint). */
export function instructorFlightsFrom(ctx: RefreshContext, fleet: Directory['fleet'], flightsOutcome: FlightsOutcome, lastFlights: LastDownload<Flight> | undefined): FlownActivity[] {
  const { settings } = ctx
  const simulatorIds = new Set(fleet.filter((a) => (settings.resources[a.id]?.kind ?? (a.aircraftClass === 'SIMULATOR' ? 'simulator' : 'aircraft')) === 'simulator').map((a) => a.id))
  const items = flightsOutcome.ok ? flightsOutcome.value.items : lastDownloadInstead(ctx, flightsOutcome.error, lastFlights)
  return items.map((f) => ({ start: f.offBlock, end: f.onBlock, simulator: f.aircraft ? simulatorIds.has(f.aircraft.id) : false }))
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
  readonly availabilityFailed: readonly string[]
  readonly students: StudentData
  readonly instructorFlights: FlownActivity[]
  readonly weather: WeekWeather
  readonly syllabusLoad: SyllabusLoad
}

export function weekBundle(ctx: RefreshContext, instructorId: string, directory: Directory, week: WeekData): DataBundle {
  const { weekStart, tz, errors } = ctx
  const { now } = ctx.deps
  const { fleet, classroomIds, classroomNames, people, classes } = directory
  const { bookings, availabilities, availabilityFailed, instructorFlights, syllabusLoad } = week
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
      ...(availabilityFailed.length > 0 ? { availabilityFailed } : {}),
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
