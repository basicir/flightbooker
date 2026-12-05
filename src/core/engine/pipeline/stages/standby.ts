import type { BookingRequest, Decision } from '../../../model/planning'
import { overlaps } from '../../../time/zoned'
import type { Evaluation } from '../../context'
import type { PlanEnv } from '../env'
import { label, option, req, standbyTimes } from '../helpers'
import type { PlanState } from '../state'

/**
 * 4. A standby döntések (SZB-15): az elmélet a párosított repülés végső helyéhez igazodik; ha ott nem fér el, vagy
 * a repülés már nincs a terven, a döntés megdől (TRV-12).
 */
export function applyStandbyDecisions(env: PlanEnv, state: PlanState): void {
  const { ctx } = env
  const { issues, standbyDecisions, standbys } = state
  for (const { index, decision, request } of standbyDecisions) {
    const pairedId = pairedFlightOf(env, state, decision, request)
    const ev = pairedId ? tryStandby(env, state, request, pairedId, decision.slot.classroomId) : undefined
    if (!pairedId || !ev) {
      issues.push({
        decisionIndex: index,
        message: pairedId
          ? `${req(request.id)}: a standby elmélet a repülés új idejében nem fér el (terem vagy résztvevő foglalt). A döntés megdőlt.`
          : `${req(request.id)}: a standby mellé párosított repülés már nincs a terven. A döntés megdőlt.`,
      })
      continue
    }
    ctx.place({ request, times: ev.times, standby: true, pairedRequestId: pairedId })
    standbys.push({ evaluation: ev, decidedBy: decision.auto ? 'autoResolved' : 'instructor', pairedRequestId: pairedId, ...(decision.comment ? { comment: decision.comment } : {}) })
  }
}

/**
 * 4. Standby elmélet bizonytalan napra (SZB-15, súlyozási dok. E16): a standby elmélet a saját idejével a
 * párosított repülés kezdetéhez kerül, és mellette az elméletnek a saját helye is megmarad (Q4): jó időben ott
 * tartják meg. Elméletenként legfeljebb egy ajánlás, dilemmaként.
 */
export function offerStandbys(env: PlanEnv, state: PlanState): void {
  const { ctx, requests } = env
  const { placed, deferred, noStandby, dilemmas, recordedIds, standbyDecisions } = state
  const standbyDecided = new Set(standbyDecisions.map((d) => d.request.id))
  // Elméletenként legfeljebb egy standby-ajánlás: a legkorábbi bizonytalan repüléshez.
  const standbyOffered = new Set<string>()
  const byStart = [...placed].map(([id, p]) => ({ id, p, times: ctx.timesOf(id) ?? p.evaluation.times }))
  byStart.sort((a, b) => a.times.startMs - b.times.startMs || a.id.localeCompare(b.id))
  for (const { id, p, times } of byStart) {
    const e = p.evaluation
    if (p.standby || p.recorded || e.request.kind !== 'flight' || e.leadDays < 3 || e.weatherRaw < 0.3 || e.weatherRaw > 0.7) continue
    const studentId = e.request.studentIds[0]!
    const theory = requests.find(
      (r) =>
        r.kind === 'theory' &&
        r.timing?.kind !== 'fixed' &&
        r.studentIds.includes(studentId) &&
        !deferred.has(r.id) &&
        !recordedIds.has(r.id) &&
        !standbyDecided.has(r.id) &&
        !standbyOffered.has(r.id) &&
        !noStandby.has(r.id),
    )
    if (!theory) continue
    const ev = tryStandby(env, state, theory, id, undefined)
    if (!ev) continue
    const slot = ctx.slotOf(ev.times, theory)
    standbyOffered.add(theory.id)
    const dId = `standby:${id}:${theory.id}`
    // Előrejelzés nélküli napon nem „bizonytalan” az idő, csak még nem ismert (A7).
    const why = e.weatherKnown ? `bizonytalan időjárású napra esik (${label(env, times.flightStartMs)})` : `olyan napra esik, amelyre még nincs előrejelzés (${label(env, times.flightStartMs)})`
    dilemmas.push({
      id: dId,
      type: 'standby',
      requestIds: [id, theory.id],
      question: 'Kerüljön mellé standby elmélet?',
      summary: `${req(id)} ${why}. A repülés marad az elsődleges, mellé ${req(theory.id)} ajánlható standbyként; az elmélet saját helye is megmarad.`,
      recommendedOptionId: e.weatherKnown ? `${dId}:igen` : `${dId}:nem`,
      options: [
        option(`${dId}:igen`, 'Standby elmélet a repülés idejére', ['Rossz idő esetén sem vész el az óra.'], ['A terem foglalt marad akkor is, ha repülnek.'], 'Az elmélet standbyként, kommenttel kerül a tervezetbe, és a repüléssel együtt mozog; a saját helye is megmarad.', {
          kind: 'standby',
          requestId: theory.id,
          slot,
          pairedRequestId: id,
          comment: 'STANDBY – rossz idő esetén elmélet',
        }),
        option(`${dId}:nem`, 'Nem kell standby ehhez az elmélethez', ['A terem szabad marad.'], ['Rossz időnél az óra elmarad.'], 'Az elmélet a saját helyén marad; a héten nem ajánlok mellé standbyt.', {
          kind: 'noStandby',
          requestId: theory.id,
        }),
      ],
      impact: 50,
    })
  }
}

/**
 * A standby elmélet helye a párosított repülés kezdetéhez igazítva, a kívánt teremmel kezdve. Ütközésből csak a
 * párosított repülés (oktató, növendék) kap felmentést (H06).
 */
function tryStandby(env: PlanEnv, state: PlanState, theory: BookingRequest, flightId: string, preferredRoom: string | undefined): Evaluation | undefined {
  const { ctx } = env
  const { avoided } = state
  const flightTimes = ctx.timesOf(flightId)
  if (!flightTimes) return undefined
  const rooms = ctx.resourcesFor(theory).map((r) => r.classroomId!)
  const ordered = preferredRoom && rooms.includes(preferredRoom) ? [preferredRoom, ...rooms.filter((r) => r !== preferredRoom)] : rooms
  const ignoreRefs = new Set([flightId, theory.id])
  for (const room of ordered) {
    const times = standbyTimes(theory, flightTimes, room)
    if ((avoided.get(theory.id) ?? []).some((a) => a.startMs === times.startMs && a.classroomId === room)) continue
    const ev = ctx.evaluate(theory, times, 'standby', { ignoreRefs })
    if (ev && ev.hardViolations.length === 0 && !ev.needsApproval) return ev
  }
  return undefined
}

/**
 * A standby döntés párosított repülése, ha még a terven van.
 */
function pairedFlightOf(env: PlanEnv, state: PlanState, d: Extract<Decision, { kind: 'standby' }>, theory: BookingRequest): string | undefined {
  const { ctx } = env
  const { placed } = state
  if (d.pairedRequestId) return placed.has(d.pairedRequestId) ? d.pairedRequestId : undefined
  // Régi döntés párosítás nélkül: a döntés idejére eső repülés a növendékek közül.
  const t = ctx.timesOfSlot(d.slot)
  for (const [id, p] of placed) {
    const times = ctx.timesOf(id)
    if (!times || p.standby || p.evaluation.request.kind !== 'flight') continue
    if (theory.studentIds.includes(p.evaluation.request.studentIds[0]!) && overlaps(times.startMs, times.endMs, t.startMs, t.endMs)) return id
  }
  return undefined
}
