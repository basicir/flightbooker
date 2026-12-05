import { toMs } from '../../../time/zoned'
import { layoutTeam, resourceVariants } from '../../teams'
import type { PlanEnv } from '../env'
import { placeTeam, req, unplaceTeam } from '../helpers'
import { keepTeam, type PlanState } from '../state'

/**
 * 1b. Csapatdöntések (KBR-07).
 */
export function applyTeamDecisions(env: PlanEnv, state: PlanState): void {
  const { ctx, teamsById, swapMinutes } = env
  const { comments, issues, teamDecisions } = state
  // A csapat tagjait egyszerre teszi a helyükre, majd együtt értékeli újra: így a limitekben a
  // csapattársak repülése is benne van. A legutóbbi döntés adja a közös kezdést, a tagok
  // döntése a gépüket. Tiszta helyen, vagy vállalt figyelmeztetéssel áll meg (H08).
  for (const [teamId, byMember] of [...teamDecisions].sort(([a], [b]) => a.localeCompare(b))) {
    const team = teamsById.get(teamId)!
    const list = [...byMember.values()].sort((a, b) => a.index - b.index)
    const latest = list[list.length - 1]!
    const chosen = team.members.map((m) => byMember.get(m.id)?.decision.slot.resourceId)
    const resources = resourceVariants(ctx, team, chosen)[0]!
    // Elmúlt kezdésű csapatdöntés nem érvényes: a csapat újra sorra kerül.
    if (toMs(latest.decision.slot.start) < ctx.nowMs) continue
    const layout = layoutTeam(ctx, team, toMs(latest.decision.slot.start), resources, swapMinutes)
    const v = placeTeam(env, team, layout)
    const accepted = list.some((x) => x.decision.acceptWarnings)
    if (v.planClash || ((v.hard || v.approval) && !accepted)) {
      unplaceTeam(env, team)
      const why = [...new Set(v.evaluations.flatMap((e) => [...e.hardViolations, ...e.warnings.filter((w) => w.kind === 'limitExceeded' || w.kind === 'doubleBooking' || w.kind === 'outsideAvailability').map((w) => w.message)]))]
      issues.push({
        decisionIndex: latest.index,
        message: v.planClash
          ? `A közös briefing csapat (${team.members.map((m) => req(m.id)).join(', ')}) egy korábbi döntés miatt nem fér a választott helyre (${why.join('; ')}). A döntés megdőlt.`
          : `A közös briefing csapat (${team.members.map((m) => req(m.id)).join(', ')}) választott helye már nem szabad (${why.join('; ')}). A döntés megdőlt, a csapat újra sorra kerül.`,
      })
      continue
    }
    keepTeam(state, team, layout, v.evaluations, latest.decision.auto ? 'autoResolved' : 'instructor', latest.index)
    for (const { decision } of list) if (decision.comment) comments.set(decision.requestId, decision.comment)
  }
}
