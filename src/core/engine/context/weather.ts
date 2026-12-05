import { requestPriorityOf } from '../../config/operations'
import type { Settings } from '../../config/schema'
import type { BookingRequest } from '../../model/planning'
import type { FlightRoute } from '../../model/route'
import type { Snapshot } from '../../model/snapshot'
import { routePointTimes } from '../../route/timing'
import { HOUR_MS, toMs } from '../../time/zoned'
import { assessHour, hourValues, type HourAssessment, type HourValues } from '../../weather/rating'
import type { Catalog } from './catalog'

/**
 * Az időjárás a tervezéshez (refaktor-terv 4.4): a bázis és az útvonal-repülőterek órái, az óránkénti megítélés a
 * növendék limitjei szerint (gyorsítótárral), a repülés időjárása (SZB-19) és az elmélet, szimulátor „rossz idejének”
 * megítélése a szóba jövő növendékek szerint (SZB-16, ELS-02). A foglalásoktól független; a gyorsítótárai tiszta
 * számítások eredményét tartják.
 */
export class WeatherView {
  readonly #settings: Settings
  readonly #catalog: Catalog
  readonly #weather = new Map<number, HourValues>()
  /** Az útvonal-repülőterek órái ICAO-kód szerint (K27, SZB-19); a bázis a `#weather`. */
  readonly #routeWeather = new Map<string, { readonly hours: Map<number, HourValues>; readonly latitude: number; readonly longitude: number }>()
  readonly #baseIcao: string | undefined
  readonly #assessments = new Map<string, HourAssessment>()
  readonly #runways: readonly number[]
  /** A repülési igények növendékei az igény elsőbbségével (SZB-16, ELS-02). */
  readonly #consideredStudents: ReadonlyArray<{ readonly priority: number; readonly studentIds: readonly string[] }>
  readonly #consideredCache = new Map<number, readonly string[]>()

  constructor(snapshot: Snapshot, settings: Settings, requests: readonly BookingRequest[], catalog: Catalog) {
    this.#settings = settings
    this.#catalog = catalog
    this.#runways = settings.airport?.runways.map((r) => r.trueHeadingDeg) ?? []

    for (const hour of snapshot.weather) this.#weather.set(Math.floor(toMs(hour.time) / HOUR_MS) * HOUR_MS, hourValues(hour, this.#runways))
    this.#baseIcao = settings.airport?.icaoCode
    for (const [icao, aw] of Object.entries(snapshot.routeWeather ?? {})) {
      if (icao === this.#baseIcao) continue
      const hours = new Map<number, HourValues>()
      for (const hour of aw.hours) hours.set(Math.floor(toMs(hour.time) / HOUR_MS) * HOUR_MS, hourValues(hour, aw.runwayHeadingsDeg))
      this.#routeWeather.set(icao, { hours, latitude: aw.latitude, longitude: aw.longitude })
    }
    this.#consideredStudents = requests.filter((r) => r.kind === 'flight').map((r) => ({ priority: requestPriorityOf(settings, r), studentIds: r.studentIds }))
  }

  /** Van-e a bázisra előrejelzés az időszak valamelyik órájára (A7). */
  hasForecast(startMs: number, endMs: number): boolean {
    return this.#hoursOf(startMs, endMs).some((h) => this.#weather.has(h))
  }

  #hoursOf(startMs: number, endMs: number): number[] {
    const hours: number[] = []
    for (let h = Math.floor(startMs / HOUR_MS) * HOUR_MS; h < endMs; h += HOUR_MS) hours.push(h)
    return hours
  }

  /** Egy repülőtér órái: a bázisé, vagy egy útvonal-repülőtéré (ismeretlennél `undefined`). */
  #hoursAt(icao: string | undefined): ReadonlyMap<number, HourValues> | undefined {
    if (icao === undefined || icao === this.#baseIcao) return this.#weather
    return this.#routeWeather.get(icao)?.hours
  }

  #coordinates = (icao: string): { latitude: number; longitude: number } | undefined => {
    if (icao === this.#baseIcao && this.#settings.airport) return this.#settings.airport
    return this.#routeWeather.get(icao)
  }

  /** `icao`: útvonal-repülőtér; hiányában a bázis. */
  assessment(studentId: string | undefined, hourMs: number, icao?: string): HourAssessment | undefined {
    const values = this.#hoursAt(icao)?.get(hourMs)
    if (!values) return undefined
    const key = `${icao === this.#baseIcao ? '' : (icao ?? '')}|${studentId ?? '-'}|${hourMs}`
    let a = this.#assessments.get(key)
    if (!a) {
      const limits = studentId ? (this.#catalog.student(studentId)?.weatherLimits ?? {}) : {}
      a = assessHour(values, this.#settings.weather.schoolMinima, limits)
      this.#assessments.set(key, a)
    }
    return a
  }

  /**
   * Repülés: a legrosszabb óra a növendék limitjei szerint. Helyi repülésnél a bázis a teljes
   * repülés alatt; útvonalasnál (K27, SZB-19) minden érintett repülőtér abban az ablakban,
   * amikor a gép ott lehet. `missing`: a repülőterek, amelyekre az ablakban nincs előrejelzés;
   * `schoolViolatedAt` és `thunderAt`: ahol a minimum sérül, illetve zivatarveszély van.
   */
  flightWeather(
    studentId: string,
    startMs: number,
    endMs: number,
    route?: FlightRoute,
  ): { raw: number; schoolViolated: boolean; known: boolean; thunder: boolean; missing: string[]; schoolViolatedAt: string[]; thunderAt: string[] } {
    const windows: Array<{ icao: string | undefined; fromMs: number; toMs: number }> = route
      ? routePointTimes(route, startMs, endMs, this.#coordinates).map((p) => ({ icao: p.icao, fromMs: p.fromMs, toMs: p.toMs }))
      : [{ icao: undefined, fromMs: startMs, toMs: endMs }]
    let raw = 1
    let known = false
    const missing = new Set<string>()
    const violatedAt = new Set<string>()
    const thunderAt = new Set<string>()
    for (const w of windows) {
      const name = w.icao ?? this.#baseIcao ?? ''
      let any = false
      for (const h of this.#hoursOf(w.fromMs, w.toMs)) {
        const a = this.assessment(studentId, h, w.icao)
        if (!a) continue
        any = any || a.hasData
        known = known || a.hasData
        raw = Math.min(raw, a.raw)
        if (a.schoolViolated) violatedAt.add(name)
        if (a.thunderRisk) thunderAt.add(name)
      }
      if (!any && route) missing.add(name)
    }
    // Útvonalon az ismeretlen repülőtér is bizonytalanná teszi a repülést.
    if (known && missing.size > 0) raw = Math.min(raw, 0.5)
    return { raw: known ? raw : 0.5, schoolViolated: violatedAt.size > 0, known, thunder: thunderAt.size > 0, missing: [...missing], schoolViolatedAt: [...violatedAt], thunderAt: [...thunderAt] }
  }

  /**
   * A szóba jövő növendékek (SZB-16): a legfeljebb `priority` elsőbbségű (legalább ilyen fontos)
   * repülési igények növendékei. Így egy kevésbé fontos igény (például helykitöltő) növendéke nem
   * változtat a fontosabb elmélet vagy szimulátor rossz idejének megítélésén (ELS-02).
   */
  #consideredFor(priority: number): readonly string[] {
    let list = this.#consideredCache.get(priority)
    if (!list) {
      list = [...new Set(this.#consideredStudents.filter((s) => s.priority <= priority).flatMap((s) => s.studentIds))].sort()
      this.#consideredCache.set(priority, list)
    }
    return list
  }

  /**
   * Elmélet és szimulátor: mennyire repülhető az óra. Rossz idő az is, amikor a szóba jövő
   * növendékek limitjei alapján senki sem repülhet (SZB-16); órák átlaga. `priority`: a
   * kiértékelt igény elsőbbsége (hiányában minden repülési igény növendéke számít).
   */
  flyabilityRaw(startMs: number, endMs: number, priority: number = Number.POSITIVE_INFINITY): number {
    const values: number[] = []
    const considered = this.#consideredFor(priority)
    for (const h of this.#hoursOf(startMs, endMs)) {
      const students = considered.length > 0 ? considered : [undefined]
      let best: number | undefined
      for (const id of students) {
        const a = this.assessment(id, h)
        if (!a) continue
        const r = a.schoolViolated ? 0 : a.raw
        best = best === undefined ? r : Math.max(best, r)
      }
      if (best !== undefined) values.push(best)
    }
    return values.length === 0 ? 0.5 : values.reduce((a, b) => a + b, 0) / values.length
  }
}
