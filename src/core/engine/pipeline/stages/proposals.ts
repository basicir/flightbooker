import { bookingStudentIds } from '../../../model/bookingStudents'
import type { BookingRequest, PlanResult, Proposal } from '../../../model/planning'
import { MINUTE_MS } from '../../../time/zoned'
import { topFactors } from '../../scoring'
import { teamUnits } from '../../teams'
import type { PlanEnv } from '../env'
import { assumptionsFor, dedupe, finalEvaluation, SAME_PLACE_TOLERANCE_MS, samePlaceAs } from '../helpers'
import type { Placed, PlanState } from '../state'

/**
 * 5. Az elhelyezések a végleges terv szerinti értékeléssel. A motorpróba-igazítás közben folyamatos (a kontextus
 * minden változásnál újraszámolja); ahol egy elhelyezés ideje emiatt eltér a kiértékelttől, újraértékeljük, hogy a
 * figyelmeztetések a valós időre szóljanak. A kézi döntéseket mindig a végleges terv mellett nézzük újra (a
 * motorpróbájuk közben dőlt el).
 */
export function finalPlacements(env: PlanEnv, state: PlanState): Placed[] {
  const { placed } = state
  return [...placed].map(([id, p]) => ({ ...p, evaluation: finalEvaluation(env, id, p) }))
}

/**
 * Az ideiglenes ellenőrzéssel megállt döntések sorszámai, amelyeket szigorúan kell újranézni: a saját motorpróbája a
 * végleges tervben is megmaradt, és emiatt a hely nem tiszta (HJ-008), vagy a végleges terv mellett sem fér a gép
 * keretébe (HJ-055).
 */
export function unfirmDecisions(state: PlanState, placedList: readonly Placed[]): number[] {
  const { provisional } = state
  const notFirm: number[] = []
  for (const x of placedList) {
    const p = provisional.get(x.evaluation.request.id)
    if (!p || x.decidedBy === 'engine' || x.standby) continue
    const e = x.evaluation
    const t = e.times
    const runUpKept = p.runUp && t.startMs < t.flightStartMs - e.request.durations.briefing * MINUTE_MS
    const unclean = p.accepted ? e.planClash : e.hardViolations.length > 0 || e.needsApproval
    if ((runUpKept && unclean) || (p.budget && (e.hardCodes.includes('reserve') || e.provisionalReserve !== undefined))) notFirm.push(p.index)
  }
  return notFirm
}

/**
 * 5. Javaslatok: a tervbe került igények és a standby elméletek, időrendben. Az áthelyezendőnek jelölt igénynél
 * (9.7) a javaslat jelzi, honnan kell átírni, vagy a jelölés kész, ha a terv szerinti hely a foglalásé.
 */
export function buildProposals(env: PlanEnv, state: PlanState, placedList: readonly Placed[]): { proposals: Proposal[]; completedMoves: Array<PlanResult['completedChanges'][number]> } {
  const { input, linked, ctx, byId, teamsById, teamOf } = env
  const { comments, teamLayouts, standbys } = state
  const evaluations = placedList.map((x) => x.evaluation)

  // Áthelyezendőnek jelölt igény: ha a terv szerinti helye ugyanaz, mint a FlightLogger-foglalásé,
  // nincs mit átírni (a jelölés kész); különben a javaslat jelzi, honnan kell átírni.
  const moveMarks = new Map(linked.plannedMoves.map((m) => [m.requestId, m]))
  const completedMoves: Array<PlanResult['completedChanges'][number]> = []
  // A terv szerinti FlightLogger-foglalás növendékei: a csapattag egységéé (pár vagy egyéni), másnál az igényé.
  const unitStudents = new Map<string, ReadonlySet<string>>()
  for (const [teamId, layout] of teamLayouts) {
    if (!teamsById.has(teamId)) continue
    for (const u of teamUnits(layout)) {
      const students = new Set(u.requestIds.flatMap((id) => byId.get(id)?.studentIds ?? []))
      for (const id of u.requestIds) unitStudents.set(id, students)
    }
  }
  const snapshotBooking = new Map(input.snapshot.bookings.map((b) => [b.id, b]))
  /**
   * Változik-e a foglalás összetétele (KBR-13, FLI-14): a FlightLogger a növendékeket nem engedi
   * átírni, ezért ilyenkor új foglalás kell, és a régi foglalás nem írható át erre a helyre.
   */
  const rebookOf = (request: BookingRequest, bookingId: string): boolean => {
    const b = snapshotBooking.get(bookingId)
    const students = b ? bookingStudentIds(b) : undefined
    if (!students) return false
    const planned = unitStudents.get(request.id) ?? new Set(request.studentIds)
    return students.length !== planned.size || students.some((id) => !planned.has(id))
  }
  const proposals: Proposal[] = placedList.map((p) => {
    const e = p.evaluation
    const comment = comments.get(e.request.id)
    const mark = moveMarks.get(e.request.id)
    const slot = ctx.slotOf(e.times, e.request)
    let change: Proposal['change']
    if (mark && !p.standby) {
      // Új összetételnél a régi foglalás ugyanazon a helyen sem jó (például a felbomló pár ott maradó tagja).
      const rebook = mark.from !== undefined && rebookOf(e.request, mark.bookingId)
      const tolerance = p.decidedBy === 'engine' ? SAME_PLACE_TOLERANCE_MS : 0
      if (mark.from && !rebook && samePlaceAs(slot, mark.from, tolerance)) completedMoves.push({ requestId: mark.requestId, kind: 'move', bookingId: mark.bookingId, slot: mark.from })
      else
        change = {
          kind: 'move',
          bookingId: mark.bookingId,
          ...(mark.from ? { from: mark.from } : {}),
          ...(mark.shared ? { shared: true as const } : {}),
          ...(mark.created ? { created: true as const } : {}),
          ...(rebook ? { rebook: true as const } : {}),
        }
    }
    return {
      requestId: e.request.id,
      slot,
      score: Math.round(e.weighted.score * 10) / 10,
      factors: topFactors(e.weighted.factors, e.weighted.factors.length),
      warnings: dedupe(e.warnings),
      standby: false,
      decidedBy: p.decidedBy,
      ...(p.dilemmaId ? { dilemmaId: p.dilemmaId } : {}),
      assumptions: assumptionsFor(e.request, evaluations),
      ...(comment ? { comment } : {}),
      ...(p.recorded ? { recorded: true } : {}),
      ...(change ? { change } : {}),
      ...(teamOf.has(e.request.id) && !p.standby ? { teamId: teamOf.get(e.request.id)! } : {}),
    }
  })
  for (const s of standbys) {
    const e = s.evaluation
    proposals.push({
      requestId: e.request.id,
      slot: ctx.slotOf(e.times, e.request),
      score: Math.round(e.weighted.score * 10) / 10,
      factors: topFactors(e.weighted.factors, e.weighted.factors.length),
      warnings: dedupe(e.warnings),
      standby: true,
      decidedBy: s.decidedBy,
      assumptions: [],
      pairedRequestId: s.pairedRequestId,
      ...(s.comment ? { comment: s.comment } : {}),
    })
  }
  proposals.sort((a, b) => a.slot.start.localeCompare(b.slot.start) || a.requestId.localeCompare(b.requestId) || Number(a.standby) - Number(b.standby))
  return { proposals, completedMoves }
}
