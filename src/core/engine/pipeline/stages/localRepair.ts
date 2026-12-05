import type { Evaluation } from '../../context'
import type { PlanEnv } from '../env'
import { alternativesCount, bestOf, keepFor, scarcityOf } from '../helpers'
import { clearUnplaced, commit, movePlaced, type PlanState } from '../state'
import { evaluateAll } from './greedy'

/**
 * Helyi javítás (7.1): a motor által egyértelműen elhelyezett foglalásokat egyenként újra kipróbálja a többi
 * mellett; ha van legalább 1 súlyozott egységgel jobb tiszta hely, oda teszi át. Ha az áthelyezés miatt egy másik
 * repülés a gép napi első repülésévé válik, és a motorpróbával bővülő ideje ütközne, az áthelyezés elmarad (H01).
 * Csak a réteg igényeit (`members`) mozgatja (ELS-02).
 */
export function repairLocally(env: PlanEnv, state: PlanState, members: ReadonlySet<string>): void {
  const { ctx, teamOf } = env
  const { placed } = state
  for (const id of [...placed.keys()].sort()) {
    const p = placed.get(id)!
    if (!members.has(id)) continue
    if (p.decidedBy !== 'engine' || p.dilemmaId || p.standby || teamOf.has(id)) continue
    const request = p.evaluation.request
    const original = ctx.occupancy.timesOf(id) ?? p.evaluation.times
    const before = new Map(ctx.occupancy.placements.filter((x) => !x.standby).map((x) => [x.request.id, x.times]))
    ctx.occupancy.unplace(id)
    const options = evaluateAll(env, state, request).filter((e) => !e.needsApproval)
    const scarcity = scarcityOf(alternativesCount(options))
    for (const e of options) ctx.evaluator.setScarcity(e, scarcity)
    const same = (e: Evaluation): boolean =>
      e.times.flightStartMs === original.flightStartMs && e.times.resourceId === original.resourceId && e.times.classroomId === original.classroomId
    const current = options.find(same)
    const best = bestOf(request, options)
    const next = best && (!current || best.weighted.weightedSum > current.weighted.weightedSum + 1) ? best : current
    if (!next || same(next)) {
      ctx.occupancy.place({ request, times: original, standby: false, keep: keepFor(request, 'engine') })
      continue
    }
    ctx.occupancy.place({ request, times: next.times, standby: false, keep: keepFor(request, 'engine') })
    // Az áthelyezés előtti állapothoz képest bővült elhelyezések (a kivételnél és a
    // visszatételnél is bővülhet egy szomszéd motorpróbája).
    const grown = new Set(
      ctx.occupancy.placements
        .filter((x) => !x.standby && x.request.id !== id)
        .filter((x) => {
          const b = before.get(x.request.id)
          return b !== undefined && (x.times.startMs < b.startMs || x.times.endMs > b.endMs)
        })
        .map((x) => x.request.id),
    )
    if (!stillClean(env, state, grown, id)) {
      ctx.occupancy.unplace(id)
      ctx.occupancy.place({ request, times: original, standby: false, keep: keepFor(request, 'engine') })
      continue
    }
    movePlaced(state, id, { ...p, evaluation: next })
  }
}

/**
 * Ismétlő kör (A1): a javítás felszabadíthatott helyet egy korábban „nincs hely” vagy figyelmeztetéses
 * igénynek; ha most van tiszta helye, dilemma nélkül bekerül. Csak a réteg igényeit (`members`) nézi.
 */
export function retryUnplaced(env: PlanEnv, state: PlanState, members: ReadonlySet<string>): void {
  const { byId } = env
  const { placed, deferred, dilemmas } = state
  for (const d of [...dilemmas]) {
    if (d.type !== 'noSlot' && d.type !== 'warningSlot') continue
    const id = d.requestIds[0]!
    if (!members.has(id)) continue
    if (placed.has(id) || deferred.has(id)) continue
    const request = byId.get(id)!
    const clean = evaluateAll(env, state, request).filter((e) => !e.needsApproval)
    const best = bestOf(request, clean)
    if (!best) continue
    commit(env, state, best, 'engine', false)
    dilemmas.splice(dilemmas.indexOf(d), 1)
    clearUnplaced(state, id)
  }
}

/**
 * A helyi javítás után: a bővült szomszédos elhelyezések tiszták maradnak-e (H01).
 */
function stillClean(env: PlanEnv, state: PlanState, ids: ReadonlySet<string>, except: string): boolean {
  const { ctx } = env
  const { placed } = state
  for (const other of ids) {
    if (other === except) continue
    const e = ctx.reevaluate(other)
    if (!e) continue
    const before = placed.get(other)?.evaluation
    const newIssue = e.hardViolations.length > (before?.hardViolations.length ?? 0) || (e.needsApproval && !before?.needsApproval)
    if (newIssue) return false
  }
  return true
}
