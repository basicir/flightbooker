import type { BookingRequest } from '../../../model/planning'
import { overlaps } from '../../../time/zoned'
import type { Evaluation } from '../../context'
import { criteriaFor } from '../../scoring'
import type { PlanEnv } from '../env'
import { differences, fixedSpan, label, option, req } from '../helpers'
import { markUnplaced, type PlanState } from '../state'

/**
 * 2. Fix időpontok ütközése (9.1): két fix időpontú igény átfed – dilemma, a döntésig az ajánlott
 * igény áll a helyén, a másik kimarad a mohó körből (HJ-034).
 */
export function resolveFixedConflicts(env: PlanEnv, state: PlanState): void {
  const { input, ctx, requests } = env
  const { placed, deferred, dilemmas, blockedFromLoop, recordedIds } = state
  const fixed = requests.filter((r) => r.timing?.kind === 'fixed' && !placed.has(r.id) && !deferred.has(r.id) && !recordedIds.has(r.id))
  for (let i = 0; i < fixed.length; i++) {
    for (let j = i + 1; j < fixed.length; j++) {
      const a = fixed[i]!
      const b = fixed[j]!
      if (blockedFromLoop.has(a.id) || blockedFromLoop.has(b.id)) continue
      const [as, ae] = fixedSpan(env, a)
      const [bs, be] = fixedSpan(env, b)
      if (!overlaps(as, ae, bs, be)) continue
      const id = `fix:${a.id}:${b.id}`
      // Érvek a két igény saját fix helyén (9.2): melyik a jobb hely, és miért.
      const atFixed = (r: BookingRequest): Evaluation | undefined => {
        const resource = ctx.catalog.resourcesFor(r)[0]
        if (!resource) return undefined
        return ctx.evaluate(r, ctx.timesAt(r, ctx.calendar.anchorsFor(r)[0]!, resource.resourceId, resource.classroomId), 'forced')
      }
      const ea = atFixed(a)
      const eb = atFixed(b)
      const keepB = ea && eb && a.kind === b.kind ? eb.weighted.weightedSum > ea.weighted.weightedSum : false
      // A döntésig az ajánlott igény áll a helyén, a másik foglalatlan (HJ-034).
      const moved = keepB ? a : b
      blockedFromLoop.add(moved.id)
      markUnplaced(state, { requestId: moved.id, reason: 'Fix időpontja ütközik egy másik fix időponttal.' }, id)
      const prosA = ea && eb && a.kind === b.kind ? differences(ea, eb, criteriaFor(a.kind, ctx.replanning), input.settings.weights) : { pros: [], cons: [] }
      const prosB = ea && eb && a.kind === b.kind ? differences(eb, ea, criteriaFor(b.kind, ctx.replanning), input.settings.weights) : { pros: [], cons: [] }
      dilemmas.push({
        id,
        type: 'fixedConflict',
        requestIds: [a.id, b.id],
        question: 'Melyik mozduljon?',
        summary: `${req(a.id)} és ${req(b.id)} fix időpontja ütközik (${label(env, as)}).`,
        recommendedOptionId: keepB ? `${id}:b` : `${id}:a`,
        options: [
          option(`${id}:a`, `${req(a.id)} marad, ${req(b.id)} halasztódik`, prosA.pros, prosA.cons, `${req(b.id)} a következő heti listába kerül; másik időpontra a térképről teheted.`, { kind: 'defer', requestId: b.id }),
          option(`${id}:b`, `${req(b.id)} marad, ${req(a.id)} halasztódik`, prosB.pros, prosB.cons, `${req(a.id)} a következő heti listába kerül; másik időpontra a térképről teheted.`, { kind: 'defer', requestId: a.id }),
        ],
        impact: 300,
      })
    }
  }
}
