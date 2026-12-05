import type { PlannedTeam, PlanResult, PlanWarning, Proposal } from '../../../model/planning'
import { toIso } from '../../../time/zoned'
import { teamUnits } from '../../teams'
import type { PlanEnv } from '../env'
import { orderDilemmas } from '../helpers'
import type { PlanState } from '../state'

/**
 * 6. Az eredmény összeállítása: a csapatok elrendezése (KBR-09), a dilemmák sorrendje (9.3), és a
 * FlightLogger-párosítás listái (9.6, 9.7) a tervezett igényekre szűkítve.
 */
export function assemble(env: PlanEnv, state: PlanState, proposals: Proposal[], warnings: PlanWarning[], completedMoves: ReadonlyArray<PlanResult['completedChanges'][number]>): PlanResult {
  const { linked, byId, teamSetup } = env
  const { deferred, dilemmas, unplaced, issues, recordedInFlightLogger, teamLayouts } = state
  const teams: PlannedTeam[] = teamSetup.teams.map((t) => {
    const layout = teamLayouts.get(t.id)
    if (!layout) return { teamId: t.id, requestIds: [...t.recorded.map((r) => r.request.id), ...t.members.map((m) => m.id)], state: 'unplaced', units: [] }
    const units = teamUnits(layout)
    return { teamId: t.id, requestIds: units.flatMap((u) => u.requestIds), state: 'placed', start: toIso(layout.startMs), end: toIso(layout.endMs), units }
  })

  const result: PlanResult = {
    proposals,
    dilemmas: orderDilemmas(dilemmas),
    unplaced: [...unplaced].sort((a, b) => a.requestId.localeCompare(b.requestId)),
    deferred: [...deferred].sort(),
    warnings,
    decisionIssues: issues,
    teams,
    recordedInFlightLogger,
    missingInFlightLogger: linked.missing.map((m) => m.requestId).filter((id) => byId.has(id)).sort(),
    cancelledInFlightLogger: linked.cancelled.filter((id) => byId.has(id)),
    supersededBookings: linked.superseded,
    plannedMoves: linked.plannedMoves.filter((m) => byId.has(m.requestId)),
    plannedCancels: linked.plannedCancels.filter((c) => byId.has(c.requestId)),
    completedChanges: [...linked.completedChanges.filter((c) => byId.has(c.requestId)), ...completedMoves],
    deferredStillBooked: linked.deferredStillBooked.filter((l) => byId.has(l.requestId)).map((l) => ({ requestId: l.requestId, bookingId: l.bookingId, slot: l.slot })),
    leftInShared: linked.leftInShared.filter((l) => byId.has(l.requestId)).map((l) => ({ requestId: l.requestId, bookingId: l.bookingId, slot: l.slot })),
  }
  return result
}
