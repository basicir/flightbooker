import { effectiveResource, effectiveStudent, matchesRef } from '../../config/operations'
import type { Settings } from '../../config/schema'
import { phaseLimitRule } from '../../config/trainingManual'
import type { LimitRule } from '../../model/limits'
import type { EffectiveStudent } from '../../model/people'
import { theoryHeadcount, type BookingRequest } from '../../model/planning'
import type { EffectiveResource, ResourceKind } from '../../model/resources'
import type { Snapshot } from '../../model/snapshot'
import type { Familiarity } from '../scoring'

/**
 * A tervezés törzsadata (refaktor-terv 4.3): növendékek, erőforrások és fajtájuk, a flotta, a növendékre vonatkozó
 * limitszabályok, a preferált gép, a kérés lehetséges gépei és termei. A foglalásoktól független; a gyorsítótárai
 * csak a pillanatképből és a beállításokból számolt értékeket tartják.
 */
export class Catalog {
  readonly #snapshot: Snapshot
  readonly #settings: Settings
  readonly #students = new Map<string, EffectiveStudent>()

  constructor(snapshot: Snapshot, settings: Settings) {
    this.#snapshot = snapshot
    this.#settings = settings
    for (const s of settings.students) this.#students.set(s.userId, effectiveStudent(settings, s))
  }

  student(id: string): EffectiveStudent | undefined {
    return this.#students.get(id)
  }

  /** Az erőforrás beállításai a géptípussal együtt (ERF-08, ERF-10). */
  readonly #resourceCache = new Map<string, EffectiveResource>()
  resource(id: string): EffectiveResource {
    let r = this.#resourceCache.get(id)
    if (!r) {
      r = effectiveResource(this.#settings, id, this.resourceKind(id), this.fleetEntry(id)?.model)
      this.#resourceCache.set(id, r)
    }
    return r
  }

  resourceKind(id: string): ResourceKind {
    const own = this.#settings.resources[id]?.kind
    if (own) return own
    return this.fleetEntry(id)?.aircraftClass === 'SIMULATOR' ? 'simulator' : 'aircraft'
  }

  readonly #fleetById = new Map<string, Snapshot['fleet'][number]>()
  fleetEntry(id: string): Snapshot['fleet'][number] | undefined {
    if (this.#fleetById.size === 0) for (const a of this.#snapshot.fleet) this.#fleetById.set(a.id, a)
    return this.#fleetById.get(id)
  }

  readonly #studentRulesCache = new Map<string, readonly LimitRule[]>()
  /** A növendékre vonatkozó szabályok: a közösek és a képzési fázis szabálya. */
  studentRules(id: string): readonly LimitRule[] {
    let rules = this.#studentRulesCache.get(id)
    if (!rules) {
      const phaseRule = phaseLimitRule(this.#settings.students.find((s) => s.userId === id)?.trainingPhase)
      rules = phaseRule ? [...this.#settings.limits.rules, phaseRule] : this.#settings.limits.rules
      this.#studentRulesCache.set(id, rules)
    }
    return rules
  }

  /**
   * A növendék adott fajtájú erőforrásra szóló preferenciái. A hivatkozás fajtája egyedi gépnél a
   * gépé, típusnál a típus flottabeli gépeié; ha a flottában nincs ilyen, nem dönthető el, és marad.
   */
  readonly #preferenceCache = new Map<string, EffectiveStudent['preferredResources']>()
  #preferencesOfKind(student: EffectiveStudent, kind: ResourceKind): EffectiveStudent['preferredResources'] {
    const key = `${kind}|${student.userId}`
    let prefs = this.#preferenceCache.get(key)
    if (!prefs) {
      prefs = student.preferredResources.filter((ref) => {
        const matching = this.#snapshot.fleet.filter((a) => matchesRef(ref, a))
        return matching.length === 0 || matching.some((a) => this.resourceKind(a.id) === kind)
      })
      this.#preferenceCache.set(key, prefs)
    }
    return prefs
  }

  /**
   * NOV-04: preferált gép vagy típus. Ha a gép nem preferált, de egy preferált géppel azonos
   * típusú, az „azonos típus” (közel olyan jó, mint a preferált). Csak az erőforrással azonos
   * fajtájú (repülőgép vagy szimulátor) preferenciák számítanak: a preferált szimulátor nem hat a
   * gépválasztásra, és fordítva.
   */
  familiarity(student: EffectiveStudent | undefined, resourceId: string): Familiarity {
    if (!student || student.preferredResources.length === 0) return 'noPreference'
    const aircraft = this.#snapshot.fleet.find((a) => a.id === resourceId)
    if (!aircraft) return 'other'
    const prefs = this.#preferencesOfKind(student, this.resourceKind(resourceId))
    if (prefs.length === 0) return 'noPreference'
    if (prefs.some((ref) => matchesRef(ref, aircraft))) return 'preferred'
    const preferredTypes = new Set(
      prefs.map((ref) => ('aircraftType' in ref ? ref.aircraftType : this.#snapshot.fleet.find((a) => a.id === ref.aircraftId)?.model)).filter((m): m is string => m !== undefined),
    )
    return preferredTypes.has(aircraft.model) ? 'sameType' : 'other'
  }

  /** A legkisebb ismert férőhely, amelybe az elmélet résztvevői beférnek. */
  smallestFittingCapacity(request: BookingRequest): number | undefined {
    const fitting = this.#snapshot.classroomIds
      .map((id) => this.#settings.classrooms[id]?.capacity)
      .filter((c): c is number => c !== undefined && c >= theoryHeadcount(request))
    return fitting.length > 0 ? Math.min(...fitting) : undefined
  }

  isPreferredClassroom(request: BookingRequest, classroomId: string): boolean {
    if (request.preferredClassroomId) return request.preferredClassroomId === classroomId
    const ranks = Object.values(this.#settings.classrooms).map((c) => c.preferenceRank)
    if (ranks.length === 0) return true
    return this.#settings.classrooms[classroomId]?.preferenceRank === Math.min(...ranks)
  }

  /** A kérés lehetséges erőforrásai (NOV-03) vagy termei (ERF-07). */
  resourcesFor(request: BookingRequest): Array<{ resourceId?: string; classroomId?: string }> {
    if (request.kind === 'theory') {
      return [...this.#snapshot.classroomIds]
        .filter((id) => {
          const c = this.#settings.classrooms[id]
          return c === undefined || c.capacity >= theoryHeadcount(request)
        })
        .sort()
        .map((classroomId) => ({ classroomId }))
    }
    const wanted: ResourceKind = request.kind === 'flight' ? 'aircraft' : 'simulator'
    const ofKind = this.#snapshot.fleet.filter((a) => !a.disabled && this.resourceKind(a.id) === wanted)
    const sid = request.studentIds[0]
    const settingsStudent = this.#settings.students.find((s) => s.userId === sid)
    // A preferált gép egyben engedélyezett is (NOV-04).
    const refs = [...(settingsStudent?.allowedResources ?? []), ...(settingsStudent?.preferredResources ?? [])]
    const allowed = ofKind.filter((a) => refs.some((ref) => matchesRef(ref, a)))
    // Szimulátornál, ha a növendéknek nincs engedélyezett szimulátora, bármelyik használható.
    const list = request.kind === 'simulator' && allowed.length === 0 ? ofKind : allowed
    return list.map((a) => a.id).sort().map((resourceId) => ({ resourceId }))
  }
}
