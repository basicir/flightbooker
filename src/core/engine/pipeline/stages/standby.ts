import type { BookingRequest, DilemmaOption } from '../../../model/planning'
import { MINUTE_MS } from '../../../time/zoned'
import type { Evaluation, Times } from '../../context'
import type { PlanEnv } from '../env'
import { callSign, option, req, slotLabel, standbyTimes } from '../helpers'
import { commit, type PlanState } from '../state'
import { placeGreedy } from './greedy'

/** A standby elmélet kommentje (9.4): a növendék is látja, a másik növendéket nem nevezi meg. */
const STANDBY_COMMENT = 'STANDBY – rossz idő esetén elmélet'

/**
 * 4. A standby elmélet zsúfolt héten (SZB-15, HJ-072): az elmélet egyetlen helye a párosított repülés idejében (jó
 * időben a repülés, rossz időben az elmélet valósul meg). A döntés a repülés végső helyéhez igazodik; ha ott nem fér
 * el, vagy a repülés már nincs a terven, a döntés megdől (TRV-12), és az elmélet a szokásos módon kap helyet (vagy
 * dilemmát).
 */
export function applyStandbyDecisions(env: PlanEnv, state: PlanState): void {
  const { issues, standbyDecisions, placed, deferred, comments } = state
  for (const { index, decision, request } of standbyDecisions) {
    if (placed.has(request.id) || deferred.has(request.id)) continue
    const flight = decision.pairedRequestId !== undefined ? flightOf(env, state, decision.pairedRequestId) : undefined
    const ev = flight ? tryStandby(env, state, request, flight, decision.slot.classroomId) : undefined
    if (!flight || !ev) {
      issues.push({
        decisionIndex: index,
        message: flight
          ? `${req(request.id)}: a standby elmélet a repülés idejében nem fér el (terem vagy résztvevő foglalt). A döntés megdőlt, az elmélet újra sorra kerül.`
          : `${req(request.id)}: a repülés, amellyel a standby elmélet egy időben lett volna, már nincs a terven. A döntés megdőlt, az elmélet újra sorra kerül.`,
      })
      placeGreedy(env, state, new Set([request.id]))
      continue
    }
    commit(env, state, ev, decision.auto ? 'autoResolved' : 'instructor', true, undefined, { decision: index, pairedRequestId: flight.id })
    if (decision.comment) comments.set(request.id, decision.comment)
  }
}

/**
 * 4. Standby lehetőség zsúfolt héten (SZB-15, HJ-072): a helyet nem kapott elmélet és repülés dilemmája („nincs hely”,
 * „Vállalod a figyelmeztetést?”) lehetőségként kínálja, hogy az elmélet egy repüléssel egy időbe kerüljön. Elméletnél
 * az oktató bármelyik repülésének idejére, repülésnél egy már tervezett elmélet idejére (az elmélet lesz a standby).
 * Csak lehetőség: az ajánlás nem változik, és a döntés mindig az oktatóé.
 */
export function offerStandbys(env: PlanEnv, state: PlanState): void {
  const { byId } = env
  const { dilemmas, unplaced } = state
  dilemmas.forEach((d, i) => {
    if (d.type !== 'noSlot' && d.type !== 'warningSlot') return
    const id = d.requestIds[0]!
    const request = byId.get(id)
    if (!request || !unplaced.some((u) => u.requestId === id)) return
    const extra = request.kind === 'theory' ? theoryOption(env, state, request, d.id) : request.kind === 'flight' ? flightOption(env, state, request, d.id) : undefined
    if (!extra) return
    // A kényszerítés előtt: az a legerősebb beavatkozás.
    const force = d.options.findIndex((o) => o.id.endsWith(':force'))
    const options = force >= 0 ? [...d.options.slice(0, force), extra, ...d.options.slice(force)] : [...d.options, extra]
    dilemmas[i] = { ...d, options }
  })
}

/** A repülés, amellyel egy standby elmélet egy időbe kerülhet: tervezett, zárolt vagy a FlightLoggerben már rögzített. */
interface PairFlight {
  readonly id: string
  readonly times: Times
  /** Ezek nem ütközések az elméletnek: a repülés igénye és (rögzítettnél) a FlightLogger-foglalása. */
  readonly refs: readonly string[]
}

function flightOf(env: PlanEnv, state: PlanState, flightId: string): PairFlight | undefined {
  const { ctx, byId } = env
  if (byId.get(flightId)?.kind !== 'flight') return undefined
  const p = state.placed.get(flightId)
  if (p) {
    const times = p.standby ? undefined : ctx.occupancy.timesOf(flightId)
    return times ? { id: flightId, times, refs: [flightId] } : undefined
  }
  const booked = state.recordedInFlightLogger.find((r) => r.requestId === flightId)
  return booked ? { id: flightId, times: ctx.timesOfSlot(booked.slot), refs: [flightId, booked.bookingId] } : undefined
}

/**
 * A terv repülései, amelyekkel elmélet egy időbe kerülhet, kezdés szerint. A nyitott dilemma ideiglenes helyén álló
 * repülés kimarad: a standby döntés a helyét rögzítené, és ezzel a dilemmát is eldöntené.
 */
function pairFlights(env: PlanEnv, state: PlanState): PairFlight[] {
  const ids = [...[...state.placed].filter(([, p]) => !p.dilemmaId).map(([id]) => id), ...state.recordedInFlightLogger.map((r) => r.requestId)]
  return ids
    .flatMap((id) => flightOf(env, state, id) ?? [])
    .sort((a, b) => a.times.startMs - b.times.startMs || a.id.localeCompare(b.id))
}

/**
 * A standby elmélet helye a repülés kezdetéhez igazítva, a kívánt teremmel kezdve. Ütközésből csak a repülés (oktató,
 * növendék) kap felmentést (H06); a résztvevőknek és a teremnek szabadnak kell lennie.
 */
function tryStandby(env: PlanEnv, state: PlanState, theory: BookingRequest, flight: PairFlight, preferredRoom: string | undefined): Evaluation | undefined {
  const { ctx } = env
  const rooms = ctx.catalog.resourcesFor(theory).map((r) => r.classroomId!)
  const ordered = preferredRoom && rooms.includes(preferredRoom) ? [preferredRoom, ...rooms.filter((r) => r !== preferredRoom)] : rooms
  const ignoreRefs = new Set([...flight.refs, theory.id])
  for (const room of ordered) {
    const times = standbyTimes(theory, flight.times, room)
    if ((state.avoided.get(theory.id) ?? []).some((a) => a.startMs === times.startMs && a.classroomId === room)) continue
    const ev = ctx.evaluate(theory, times, 'standby', { ignoreRefs })
    if (ev && ev.hardViolations.length === 0 && !ev.needsApproval) return ev
  }
  return undefined
}

const better = (a: Evaluation, b: Evaluation | undefined): boolean => !b || a.weighted.weightedSum > b.weighted.weightedSum

/** Elmélet: a legjobb repülés, amelynek idejében standbyként elfér. A fix időpontú elmélet ideje adott, az kimarad. */
function theoryOption(env: PlanEnv, state: PlanState, theory: BookingRequest, dilemmaId: string): DilemmaOption | undefined {
  if (theory.timing?.kind === 'fixed') return undefined
  let best: { flight: PairFlight; ev: Evaluation } | undefined
  for (const flight of pairFlights(env, state)) {
    const ev = tryStandby(env, state, theory, flight, undefined)
    if (ev && better(ev, best?.ev)) best = { flight, ev }
  }
  if (!best) return undefined
  const { flight, ev } = best
  // A repülés a mostani helyén marad: a döntés rögzíti (a rögzített és a már döntéssel elhelyezett repülésnél nem kell).
  const pinned = state.placed.get(flight.id)
  const pin = pinned && pinned.decidedBy === 'engine' && !pinned.recorded ? [{ kind: 'assign' as const, requestId: flight.id, slot: env.ctx.slotOf(flight.times, pinned.evaluation.request), acceptWarnings: false }] : []
  return {
    ...option(
      `${dilemmaId}:standby:${flight.id}`,
      `Standby elmélet ${req(flight.id)} idejében: ${slotLabel(env, ev.times, theory)}`,
      ['Rossz időben az elmélet megtartható.'],
      ['Jó időben az elmélet elmarad, mert akkor a repülés valósul meg.'],
      `Az elmélet standbyként, kommenttel kerül a tervezetbe ${req(flight.id)} idejére, és vele együtt mozog${pin.length > 0 ? '; a repülés a mostani helyén marad' : ''}.`,
      { kind: 'standby', requestId: theory.id, slot: env.ctx.slotOf(ev.times, theory), pairedRequestId: flight.id, comment: STANDBY_COMMENT, crowded: true },
    ),
    ...(pin.length > 0 ? { also: pin } : {}),
  }
}

/**
 * Repülés: egy motor által tervezett elmélet ideje, ahol a repülés tiszta helyet kap, és az elmélet standbyként mellette
 * elfér. A legjobb pontú lehetőség. A kontextus nem változik: az elmélet a repülés értékelésében nem ütközés.
 */
function flightOption(env: PlanEnv, state: PlanState, flight: BookingRequest, dilemmaId: string): DilemmaOption | undefined {
  const { ctx, teamOf } = env
  if (flight.timing?.kind === 'fixed' || teamOf.has(flight.id)) return undefined
  const avoid = state.avoided.get(flight.id) ?? []
  const theories = [...state.placed.values()]
    .filter((p) => p.evaluation.request.kind === 'theory' && p.decidedBy === 'engine' && !p.standby && !p.recorded && !p.dilemmaId && p.evaluation.request.timing?.kind !== 'fixed')
    .map((p) => ({ request: p.evaluation.request, times: ctx.occupancy.timesOf(p.evaluation.request.id) ?? p.evaluation.times }))
    .sort((a, b) => a.times.startMs - b.times.startMs || a.request.id.localeCompare(b.request.id))
  let best: { theory: BookingRequest; flight: Evaluation; standby: Evaluation } | undefined
  for (const t of theories) {
    for (const r of ctx.catalog.resourcesFor(flight)) {
      // A foglalás az elmélettel együtt kezdődik (a motorpróba a briefing után jön, ha ez a gép napi első repülése).
      const at = ctx.timesAt(flight, t.times.startMs + flight.durations.briefing * MINUTE_MS, r.resourceId, r.classroomId)
      const times = ctx.occupancy.withRunUp(flight, { ...at, startMs: t.times.startMs }, 'start')
      if (avoid.some((a) => a.startMs === times.startMs && a.resourceId === times.resourceId)) continue
      const ev = ctx.evaluate(flight, times, 'normal', { ignoreRefs: new Set([t.request.id]) })
      if (!ev || ev.hardViolations.length > 0 || ev.needsApproval || !better(ev, best?.flight)) continue
      const standby = tryStandby(env, state, t.request, { id: flight.id, times: ev.times, refs: [flight.id] }, t.times.classroomId)
      if (standby) best = { theory: t.request, flight: ev, standby }
    }
  }
  if (!best) return undefined
  const { theory, flight: ev, standby } = best
  return {
    ...option(
      `${dilemmaId}:standby:${theory.id}`,
      `${req(flight.id)} ${req(theory.id)} idejében, az elmélet standbyként: ${slotLabel(env, ev.times, flight)}${ev.times.resourceId ? `, ${callSign(env, ev.times.resourceId)}` : ''}`,
      ['A repülés a héten sorra kerül.', 'Rossz időben az elmélet megtartható.'],
      ['Jó időben az elmélet elmarad, mert akkor a repülés valósul meg.'],
      `${req(theory.id)} standbyként, kommenttel a repüléssel egy időben marad, és vele együtt mozog.`,
      { kind: 'assign', requestId: flight.id, slot: ctx.slotOf(ev.times, flight), acceptWarnings: false },
    ),
    also: [{ kind: 'standby', requestId: theory.id, slot: ctx.slotOf(standby.times, theory), pairedRequestId: flight.id, comment: STANDBY_COMMENT, crowded: true }],
  }
}
