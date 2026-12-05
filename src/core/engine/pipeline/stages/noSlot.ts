import { acceptedLimitsOf, type Evaluation } from '../../context'
import { criteriaFor } from '../../scoring'
import type { PlanEnv } from '../env'
import { callSign, differences, explainNoSlot, keepFor, mildestOf, option, priorityOf, req, slotLabel, thresholdFor, warningSeverity } from '../helpers'
import { markUnplaced, type Placed, type PlanState } from '../state'

/**
 * 3. Nincs tiszta hely (9.1, 9.2): figyelmeztetéses hely („Vállalod a figyelmeztetést?”), vagy „nincs hely”
 * dilemma halasztással, csere-lehetőséggel és kényszerítéssel.
 */
export function noCleanSlot(env: PlanEnv, state: PlanState, id: string, warningList: readonly Evaluation[]): void {
  const { input, ctx, byId, teamOf } = env
  const { placed, dilemmas } = state
  const request = byId.get(id)!
  const warn = mildestOf(request, warningList)
  if (warn) {
    const dId = `warn:${id}`
    const reasons = [...new Set(warn.warnings.filter((w) => w.kind === 'limitExceeded' || w.kind === 'doubleBooking' || w.kind === 'outsideAvailability').map((w) => w.message))]
    // Enyhe figyelmeztetésnél (csak a ráérésen kívül) a vállalás az ajánlás, máskor a halasztás.
    const mild = warningSeverity(warn) <= 1
    markUnplaced(state, {
      requestId: id,
      reason: `Szabad hely nincs, csak figyelmeztetéssel fér be (${slotLabel(env, warn.times, request)}${warn.times.resourceId ? `, ${callSign(env, warn.times.resourceId)}` : ''}): ${reasons.join('; ') || 'figyelmeztetés'}.`,
      suggestion: ctx.slotOf(warn.times, request),
    }, dId)
    dilemmas.push({
      id: dId,
      type: 'warningSlot',
      requestIds: [id],
      question: 'Vállalod a figyelmeztetést?',
      summary: `${req(id)} a héten csak figyelmeztetéssel fér be: ${slotLabel(env, warn.times, request)}.`,
      recommendedOptionId: mild ? `${dId}:accept` : `${dId}:defer`,
      options: [
        option(`${dId}:accept`, `Foglalás ${slotLabel(env, warn.times, request)}, a figyelmeztetés vállalásával`, ['A heti terv teljes marad.'], reasons, 'A foglalás a figyelmeztetéssel együtt kerül a tervezetbe.', {
          kind: 'assign',
          requestId: id,
          slot: ctx.slotOf(warn.times, request),
          acceptWarnings: true,
          acceptedLimits: acceptedLimitsOf(warn.warnings),
        }),
        option(`${dId}:defer`, 'Halasztás a következő hétre', ['Nincs limit-túllépés vagy ütközés.'], ['Az igény egy héttel később teljesül.'], 'Az igény a következő heti listába kerül.', {
          kind: 'defer',
          requestId: id,
        }),
      ],
      impact: 200,
    })
    return
  }
  const dId = `none:${id}`
  // Csere-lehetőség (9.2): átveheti egy már elhelyezett, azonos fajta igény helyét,
  // amely ezután újratervezésre kerül. A legkisebb pontú két helyet ajánljuk. Fontosabb
  // (kisebb elsőbbségi számú) igény helyét nem ajánlja (ELS-03).
  const swaps: Array<{ own: Evaluation; other: Placed }> = []
  for (const other of [...placed.values()]) {
    const o = other.evaluation
    if (other.decidedBy !== 'engine' || other.standby || other.dilemmaId || o.request.kind !== request.kind || teamOf.has(o.request.id)) continue
    if (priorityOf(env, o.request) < priorityOf(env, request)) continue
    const oTimes = ctx.occupancy.timesOf(o.request.id) ?? o.times
    ctx.occupancy.unplace(o.request.id)
    const own = ctx.evaluate(request, ctx.timesAt(request, oTimes.flightStartMs, oTimes.resourceId, oTimes.classroomId), 'normal')
    ctx.occupancy.place({ request: o.request, times: oTimes, standby: false, keep: keepFor(o.request, 'engine') })
    if (own && !own.needsApproval) swaps.push({ own, other })
  }
  swaps.sort((a, b) => a.other.evaluation.weighted.weightedSum - b.other.evaluation.weighted.weightedSum || a.other.evaluation.request.id.localeCompare(b.other.evaluation.request.id))
  const swapOptions = swaps.slice(0, 2).map(({ own, other }) => {
    const otherId = other.evaluation.request.id
    const diff = differences(own, other.evaluation, criteriaFor(request.kind, ctx.replanning), input.settings.weights)
    return {
      gain: own.weighted.weightedSum - other.evaluation.weighted.weightedSum,
      option: option(
        `${dId}:csere:${otherId}`,
        `${req(id)} kapja ${req(otherId)} helyét: ${slotLabel(env, own.times, request)}`,
        diff.pros,
        diff.cons,
        `${req(otherId)} újratervezésre kerül; ha nincs más helye, ő kerül dilemmába.`,
        { kind: 'assign', requestId: id, slot: ctx.slotOf(own.times, request), acceptWarnings: false },
      ),
    }
  })
  const best = swapOptions.reduce<(typeof swapOptions)[number] | undefined>((x, y) => (!x || y.gain > x.gain ? y : x), undefined)
  const { text: why, closest, blockers, closestText } = explainNoSlot(env, request)
  // Kényszerítés (9.2): a legközelebbi helyre kézi felülbírálással, a sértett feltételek vállalásával.
  const forceOption = closest
    ? option(
        `${dId}:force`,
        `Foglalás erőltetése: ${slotLabel(env, closest.times, request)}${closest.times.resourceId ? `, ${callSign(env, closest.times.resourceId)}` : ''}`,
        ['Az igény a héten teljesül.'],
        closest.details.map((x) => `Felülbírálod: ${x}.`),
        'A foglalás kézi felülbírálással kerül a tervezetbe; a tervezet figyelmeztetésként jelzi a sértett feltételt.',
        // A kényszerítés a felsorolt kizáró feltételeket bírálja felül; limitet nem vállal (HJ-012).
        { kind: 'assign', requestId: id, slot: ctx.slotOf(closest.times, request), acceptWarnings: true, acceptedLimits: [] },
      )
    : undefined
  markUnplaced(state, { requestId: id, reason: why, ...(closest ? { suggestion: ctx.slotOf(closest.times, request) } : {}) }, dId)
  dilemmas.push({
    id: dId,
    type: 'noSlot',
    requestIds: [id],
    question: 'Mi történjen vele?',
    summary: `${req(id)} a héten nem helyezhető el. ${why}`,
    headline: `${req(id)} a héten nem helyezhető el.${closestText ? ` ${closestText}` : ''}`,
    ...(blockers ? { blockers } : {}),
    recommendedOptionId: best && best.gain >= thresholdFor(env, request.kind) ? best.option.id : `${dId}:defer`,
    options: [
      option(`${dId}:defer`, 'Halasztás a következő hétre', ['A többi foglalás változatlan marad.'], ['Az igény egy héttel később teljesül.'], 'Az igény a következő heti listába kerül.', { kind: 'defer', requestId: id }),
      ...swapOptions.map((s) => s.option),
      ...(forceOption ? [forceOption] : []),
    ],
    impact: 150,
  })
}
