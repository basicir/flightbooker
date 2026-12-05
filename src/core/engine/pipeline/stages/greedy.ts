import type { BookingRequest } from '../../../model/planning'
import type { Evaluation } from '../../context'
import { advantage, criteriaFor } from '../../scoring'
import type { PlanEnv } from '../env'
import { advantageText, alternativesCount, bestOf, differences, instructorOverlap, option, ORDER_INDEPENDENT, req, sameGroup, sameStudent, scarcityOf, slotLabel, thresholdFor } from '../helpers'
import { commit, type PlanState } from '../state'
import { noCleanSlot } from './noSlot'

/**
 * Az igény összes vizsgált helye, tiszta és figyelmeztetéses egyaránt (3. lépés): a kezdések és az erőforrások
 * igényenként gyorsítótárazva, a döntéssel kerülendő helyek nélkül.
 */
export function evaluateAll(env: PlanEnv, state: PlanState, request: BookingRequest): Evaluation[] {
  const { ctx } = env
  const { avoided, anchorCache, resourceCache } = state
  let anchors = anchorCache.get(request.id)
  if (!anchors) anchorCache.set(request.id, (anchors = ctx.calendar.anchorsFor(request)))
  let resources = resourceCache.get(request.id)
  if (!resources) resourceCache.set(request.id, (resources = ctx.catalog.resourcesFor(request)))
  const avoid = avoided.get(request.id) ?? []
  const result: Evaluation[] = []
  for (const r of resources) {
    const extra = r.resourceId ? ctx.slots.gapAnchorsFor(request, r.resourceId) : []
    const list = extra.length > 0 ? [...new Set([...anchors, ...extra])].sort((a, b) => a - b) : anchors
    for (const anchor of list) {
      const times = ctx.timesAt(request, anchor, r.resourceId, r.classroomId)
      if (avoid.some((a) => a.startMs === times.startMs && a.resourceId === times.resourceId && a.classroomId === times.classroomId)) continue
      const e = ctx.candidates.evaluate(request, times)
      if (e) result.push(e)
    }
  }
  return result
}

/**
 * 3. Mohó elhelyezés dilemma-felismeréssel (7.1, 9.1): mindig a legnehezebben elhelyezhető igény kerül sorra,
 * a legjobb tiszta helyére. Tiszta hely nélkül figyelmeztetéses vagy „nincs hely” dilemma jön; ha egy másik igény
 * is ugyanazt a helyet akarja, és a súlyozott előny a küszöb alatt van, verseny-dilemma. A `remaining` a réteg még
 * el nem helyezett igényei; a kör törli belőle, amit elhelyez vagy dilemmába tesz.
 */
export function placeGreedy(env: PlanEnv, state: PlanState, remaining: Set<string>): void {
  const { input, ctx, requests, byId } = env
  const { dilemmas } = state
  let guard = requests.length * 4 + 10
  while (remaining.size > 0 && guard-- > 0) {
    const evaluated = new Map<string, { clean: Evaluation[]; warning: Evaluation[]; alternatives: number; best?: Evaluation }>()
    for (const id of [...remaining].sort()) {
      const request = byId.get(id)!
      const all = evaluateAll(env, state, request)
      const clean = all.filter((e) => !e.needsApproval)
      const warning = all.filter((e) => e.needsApproval)
      const alternatives = alternativesCount(clean)
      for (const e of all) ctx.evaluator.setScarcity(e, scarcityOf(alternatives))
      const best = bestOf(request, clean)
      evaluated.set(id, { clean, warning, alternatives, ...(best ? { best } : {}) })
    }

    // Nincs tiszta hely: figyelmeztetéses hely vagy „nincs hely” dilemma
    for (const [id, s] of evaluated) {
      if (s.best) continue
      remaining.delete(id)
      noCleanSlot(env, state, id, s.warning)
    }
    if (remaining.size === 0) break

    // A legnehezebben elhelyezhető igény: fix időpont, majd kevés hely, majd magas pont
    const candidates = [...remaining].map((id) => ({ id, s: evaluated.get(id)! })).filter((x) => x.s.best)
    candidates.sort((x, y) => {
      const fx = byId.get(x.id)!.timing?.kind === 'fixed' ? 0 : 1
      const fy = byId.get(y.id)!.timing?.kind === 'fixed' ? 0 : 1
      return fx - fy || x.s.alternatives - y.s.alternatives || y.s.best!.weighted.score - x.s.best!.weighted.score || x.id.localeCompare(y.id)
    })
    const chosen = candidates[0]!
    const R = byId.get(chosen.id)!
    const S = chosen.s.best!
    const threshold = thresholdFor(env, R.kind)

    // Verseny: más igény is ezt a helyet akarja (legjobb helye átfed)
    let rival: { request: BookingRequest; at: Evaluation } | undefined
    for (const other of candidates.slice(1)) {
      const Q = byId.get(other.id)!
      if (!sameGroup(R, Q) || Q.timing?.kind === 'fixed' || R.timing?.kind === 'fixed') continue
      if (!other.s.best || !instructorOverlap(other.s.best.times, S.times)) continue
      const atS = bestOf(Q, other.s.clean.filter((e) => instructorOverlap(e.times, S.times)))
      if (!atS) continue
      if (!rival || atS.weighted.weightedSum > rival.at.weighted.weightedSum) rival = { request: Q, at: atS }
    }

    if (!rival) {
      commit(env, state, S, 'engine', false)
      remaining.delete(R.id)
      continue
    }

    // Valódi verseny csak akkor van, ha mindkettő legalább a küszöbnyit veszít, ha nem kapja
    // meg a helyet; különben a kisebb veszteségű dilemma nélkül a következő helyére kerül.
    // A veszteségbe csak a versenyzőt érintő feltételek számítanak: az oktató napjának összetétele
    // (terhelés, folyamatos program, motorpróba) ugyanúgy alakul, akárki kapja a helyet – a
    // vesztes a győztes mellé is kerülhet –, ezért az nem verseny.
    const ownSide = (e: Evaluation): number =>
      criteriaFor(e.request.kind, ctx.replanning).reduce((sum, c) => (ORDER_INDEPENDENT.has(c) ? sum : sum + input.settings.weights[c] * (e.subScores[c] ?? 0)), 0)
    const regret = (own: Evaluation, list: readonly Evaluation[]): number => {
      const alternatives = list.filter((e) => !instructorOverlap(e.times, S.times) && !instructorOverlap(e.times, rival!.at.times))
      if (alternatives.length === 0) return Number.POSITIVE_INFINITY
      const bestAlt = alternatives.reduce((x, y) => (x.weighted.weightedSum >= y.weighted.weightedSum ? x : y))
      return ownSide(own) - ownSide(bestAlt)
    }
    const regretR = regret(S, chosen.s.clean)
    const regretQ = regret(rival.at, evaluated.get(rival.request.id)!.clean)
    if (regretQ < threshold || regretR < threshold) {
      const winner = regretR >= regretQ ? S : rival.at
      commit(env, state, winner, 'engine', false)
      remaining.delete(winner.request.id)
      continue
    }

    const criteria = criteriaFor(R.kind, ctx.replanning)
    const adv = advantage(S.subScores, rival.at.subScores, criteria, input.settings.weights)
    if (adv <= -threshold) {
      commit(env, state, rival.at, 'engine', false)
      remaining.delete(rival.request.id)
      continue
    }
    if (adv >= threshold) {
      commit(env, state, S, 'engine', false)
      remaining.delete(R.id)
      continue
    }

    // Ugyanannak a növendéknek két igénye között nincs verseny-dilemma (HJ-061): a növendékhez kötött szempontok
    // egyformák, a sorrendet a feladatsor köti (ELS-05). A küszöb alatti előnynél a sorban korábbi kapja a helyet,
    // sor nélkül a nagyobb pontú; a döntést a motor hozza (a helyi javítás is mozgathatja).
    if (sameStudent(R, rival.request)) {
      const order = ctx.occupancy.sequenceOrder(R.id, rival.request.id)
      const winner = order !== undefined ? (order < 0 ? S : rival.at) : adv >= 0 ? S : rival.at
      commit(env, state, winner, 'engine', false)
      remaining.delete(winner.request.id)
      continue
    }

    // Dilemma: a súlyozott előny a küszöb alatt
    const dId = `verseny:${R.id}:${rival.request.id}:${S.times.startMs}`
    const winnerIsR = adv >= 0
    const win = winnerIsR ? S : rival.at
    const prosCons = (a: Evaluation, b: Evaluation): { pros: string[]; cons: string[] } => differences(a, b, criteria, input.settings.weights)
    const optR = prosCons(S, rival.at)
    const optQ = prosCons(rival.at, S)
    dilemmas.push({
      id: dId,
      type: 'competition',
      requestIds: [R.id, rival.request.id],
      question: 'Melyik kapja a helyet?',
      summary: `${req(R.id)} és ${req(rival.request.id)} ugyanarra a helyre pályázik: ${slotLabel(env, S.times, R)}. Ajánlás: ${req(win.request.id)} (${advantageText(env, adv, R.kind)}).`,
      recommendedOptionId: `${dId}:${win.request.id}`,
      options: [
        option(`${dId}:${R.id}`, `${req(R.id)} kapja: ${slotLabel(env, S.times, R)}`, optR.pros, optR.cons, `${req(rival.request.id)} a következő legjobb helyre kerül.`, {
          kind: 'assign',
          requestId: R.id,
          slot: ctx.slotOf(S.times, R),
          acceptWarnings: false,
        }),
        option(`${dId}:${rival.request.id}`, `${req(rival.request.id)} kapja: ${slotLabel(env, rival.at.times, rival.request)}`, optQ.pros, optQ.cons, `${req(R.id)} a következő legjobb helyre kerül.`, {
          kind: 'assign',
          requestId: rival.request.id,
          slot: ctx.slotOf(rival.at.times, rival.request),
          acceptWarnings: false,
        }),
      ],
      // A verseny a figyelmeztetéses és a „nincs hely” dilemma után jön (9.3).
      impact: 100 + Math.min(49, Math.max(S.weighted.score, rival.at.weighted.score) / 2),
    })
    commit(env, state, win, 'engine', false, dId)
    remaining.delete(win.request.id)
  }
}
