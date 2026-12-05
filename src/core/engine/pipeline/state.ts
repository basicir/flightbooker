import type { BookedInFlightLogger, BookingRequest, Decision, DecisionIssue, Dilemma, Proposal, UnplacedRequest } from '../../model/planning'
import { toMs } from '../../time/zoned'
import type { Evaluation, Times } from '../context'
import type { ActiveTeam, TeamLayout } from '../teams'
import type { PlanEnv } from './env'
import { keepFor } from './helpers'
import type { TraceEntry, TracePlace } from './trace'

/** Egy elhelyezett igény a futás közben. */
export interface Placed {
  readonly evaluation: Evaluation
  readonly decidedBy: Proposal['decidedBy']
  readonly standby: boolean
  dilemmaId?: string
  readonly recorded?: boolean
  /** Standby elméletnél a repülés, amellyel egy időben van (SZB-15, HJ-072). */
  readonly pairedRequestId?: string
}

type AssignDecision = Extract<Decision, { kind: 'assign' }>
type StandbyDecision = Extract<Decision, { kind: 'standby' }>

/**
 * A tervezési futás menet közbeni állapota (refaktor-terv 3.1): a gyűjtemények, amelyeket a lépések
 * (0–5.) közösen írnak és olvasnak, egy helyen. A gyűjtemények maguk nem cserélődnek, csak a
 * tartalmuk változik.
 *
 * Az igény helye (3.4) – elhelyezett (`placed`), zárolt (`placed`, `recorded`), FlightLoggerben rögzített
 * (`recordedInFlightLogger`), halasztott (`deferred`) vagy el nem helyezett (`unplaced`) – csak olvasható
 * nézet: írni csak a lenti műveletekkel lehet, így a helyek és a `recordedIds` együtt mozognak. Minden helyváltozás a
 * lépésnaplóba (`trace`, 3.6) is bekerül.
 */
export interface PlanState {
  /** Az elhelyezett igények (a standby elméletek is: az elmélet egyetlen helye, HJ-072). */
  readonly placed: ReadonlyMap<string, Placed>
  readonly deferred: ReadonlySet<string>
  /** Az oktatói döntések kommentjei igényenként. */
  readonly comments: Map<string, string>
  /** A döntéssel kerülendő helyek igényenként. */
  readonly avoided: Map<string, Times[]>
  readonly dilemmas: Dilemma[]
  readonly unplaced: readonly UnplacedRequest[]
  /** A nem alkalmazható döntések (TRV-12). */
  readonly issues: DecisionIssue[]
  /** A mohó körből kimaradó igények (fix ütközés vesztese, el nem helyezett csapat tagja). */
  readonly blockedFromLoop: Set<string>
  readonly recordedInFlightLogger: readonly BookedInFlightLogger[]
  /** A FlightLoggerben már meglévő (vagy rögzített) igények (H02, 9.6): a motor nem tervezi őket. */
  readonly recordedIds: ReadonlySet<string>
  /** Az elhelyezett csapatok elrendezése (a rögzítési listához, KBR-09). */
  readonly teamLayouts: Map<string, TeamLayout>
  /** Csapatdöntések tagonként, a döntés sorszámával (KBR-07). */
  readonly teamDecisions: Map<string, Map<string, { index: number; decision: AssignDecision }>>
  /** A vállalt figyelmeztetéses döntések: a mohó kör után kerülnek a tervbe (LIM-02, 8.4). */
  readonly acceptedLater: Array<{ index: number; decision: AssignDecision; request: BookingRequest }>
  /** Ideiglenes ellenőrzéssel megállt kézi döntések (HJ-008: saját motorpróba, HJ-055: gépóra-keret). */
  readonly provisional: Map<string, { readonly index: number; readonly accepted: boolean; readonly runUp: boolean; readonly budget: boolean }>
  /**
   * A zsúfolt hét standby döntései (SZB-15, HJ-072), elméletenként a legutóbbi: az elmélet a mohó körből kimarad, és a
   * 4. lépésben a párosított repülés végső helyéhez igazodva kap helyet.
   */
  readonly standbyDecisions: Array<{ index: number; decision: StandbyDecision; request: BookingRequest }>
  /** Igényenként a vizsgált kezdések és erőforrások (a mohó kör gyorsítótára). */
  readonly anchorCache: Map<string, number[]>
  readonly resourceCache: Map<string, Array<{ resourceId?: string; classroomId?: string }>>
  /** A lépésnapló (3.6): az igények helyének változásai sorban; a szakasz nevét a szakasz végén kapják meg. */
  readonly trace: readonly TraceEntry[]
}

/** Az igények helyeinek írható alakja: csak az itteni műveletek látják. */
interface Places {
  readonly placed: Map<string, Placed>
  readonly deferred: Set<string>
  readonly unplaced: UnplacedRequest[]
  readonly recordedInFlightLogger: BookedInFlightLogger[]
  readonly recordedIds: Set<string>
  readonly trace: TraceEntry[]
}

const places = (state: PlanState): Places => state as unknown as Places
const placeOf = (t: Times): TracePlace => ({ startMs: t.startMs, resourceId: t.resourceId, classroomId: t.classroomId })
const note = (state: PlanState, entry: TraceEntry): void => {
  places(state).trace.push(entry)
}

export function createPlanState(): PlanState {
  const state: PlanState & Places = {
    placed: new Map(),
    deferred: new Set(),
    comments: new Map(),
    avoided: new Map(),
    dilemmas: [],
    unplaced: [],
    issues: [],
    blockedFromLoop: new Set(),
    recordedInFlightLogger: [],
    recordedIds: new Set(),
    teamLayouts: new Map(),
    teamDecisions: new Map(),
    acceptedLater: [],
    provisional: new Map(),
    standbyDecisions: [],
    anchorCache: new Map(),
    resourceCache: new Map(),
    trace: [],
  }
  return state
}

// ---------- Az igények helyének műveletei (3.4) ----------

/**
 * Az igény a helyére kerül: a kontextusban is, és az elhelyezettek közé. `extra.decision`: az oktatói döntés sorszáma
 * (csak a lépésnaplóhoz); `extra.pairedRequestId`: standby elméletnél a repülés, amellyel egy időben van (HJ-072).
 */
export function commit(
  env: PlanEnv,
  state: PlanState,
  e: Evaluation,
  decidedBy: Proposal['decidedBy'],
  standby: boolean,
  dilemmaId?: string,
  extra: { recorded?: boolean; decision?: number; pairedRequestId?: string } = {},
): void {
  const paired = extra.pairedRequestId !== undefined ? { pairedRequestId: extra.pairedRequestId } : {}
  env.ctx.occupancy.place({ request: e.request, times: e.times, standby, keep: keepFor(e.request, decidedBy), ...paired })
  places(state).placed.set(e.request.id, { evaluation: e, decidedBy, standby, ...(dilemmaId ? { dilemmaId } : {}), ...(extra.recorded ? { recorded: true } : {}), ...paired })
  note(state, {
    event: extra.recorded ? 'locked' : 'placed',
    requestId: e.request.id,
    by: decidedBy,
    ...(extra.decision !== undefined ? { decision: extra.decision } : {}),
    ...(dilemmaId ? { dilemmaId } : {}),
    place: placeOf(e.times),
  })
}

/** A csapat tagjai a közös elrendezés szerinti helyükre kerülnek (KBR-07, KBR-09); a kontextusban már ott vannak. */
export function keepTeam(state: PlanState, team: ActiveTeam, layout: TeamLayout, evaluations: readonly Evaluation[], decidedBy: Proposal['decidedBy'], decision?: number): void {
  team.members.forEach((m, i) => places(state).placed.set(m.id, { evaluation: evaluations[i]!, decidedBy, standby: false }))
  state.teamLayouts.set(team.id, layout)
  team.members.forEach((m, i) =>
    note(state, { event: 'team', requestId: m.id, by: decidedBy, ...(decision !== undefined ? { decision } : {}), teamId: team.id, place: placeOf(evaluations[i]!.times) }),
  )
}

/**
 * A vállalt figyelmeztetéses döntés (LIM-02, 8.4) már a tervhez tartozik, de a kontextusban csak le van foglalva:
 * a mohó kör után kerül a helyére (`placeAcceptedLater`).
 */
export function holdAccepted(state: PlanState, e: Evaluation, decision: number): void {
  places(state).placed.set(e.request.id, { evaluation: e, decidedBy: 'instructor', standby: false })
  note(state, { event: 'held', requestId: e.request.id, by: 'instructor', decision, place: placeOf(e.times) })
}

/** Az elhelyezett igény jobb helyre került (helyi javítás); a kontextusban már ott van. */
export function movePlaced(state: PlanState, id: string, placed: Placed): void {
  places(state).placed.set(id, placed)
  note(state, { event: 'moved', requestId: id, by: placed.decidedBy, place: placeOf(placed.evaluation.times) })
}

/** Az igény kikerül az elhelyezettek közül (a későbbi halasztás, H17); a kontextusból a hívó veszi ki. */
export function withdraw(state: PlanState, id: string, decision?: number): void {
  places(state).placed.delete(id)
  note(state, { event: 'withdrawn', requestId: id, ...(decision !== undefined ? { decision } : {}) })
}

/** Halasztás a következő hétre (a döntés sorszámával). */
export function defer(state: PlanState, id: string, decision?: number): void {
  places(state).deferred.add(id)
  note(state, { event: 'deferred', requestId: id, ...(decision !== undefined ? { decision } : {}) })
}

/** Az igény a héten nem került helyre (az okkal, és ha van, a legközelebbi hellyel); `dilemmaId`: a dilemmája. */
export function markUnplaced(state: PlanState, entry: UnplacedRequest, dilemmaId?: string): void {
  places(state).unplaced.push(entry)
  note(state, { event: 'unplaced', requestId: entry.requestId, ...(dilemmaId ? { dilemmaId } : {}) })
}

/** Az ismétlő körben mégis helyet kapott igény kikerül az el nem helyezettek közül (A1). */
export function clearUnplaced(state: PlanState, id: string): void {
  const unplaced = places(state).unplaced
  const u = unplaced.findIndex((x) => x.requestId === id)
  if (u < 0) return
  unplaced.splice(u, 1)
  note(state, { event: 'retried', requestId: id })
}

/** A FlightLoggerben már meglévő foglalás (9.6): a motor nem tervezi újra, a foglalás foglalja a helyét. */
export function recordInFlightLogger(state: PlanState, entry: BookedInFlightLogger): void {
  places(state).recordedIds.add(entry.requestId)
  places(state).recordedInFlightLogger.push(entry)
  const { slot } = entry
  note(state, { event: 'inFlightLogger', requestId: entry.requestId, bookingId: entry.bookingId, place: { startMs: toMs(slot.start), resourceId: slot.resourceId, classroomId: slot.classroomId } })
}

/**
 * A rögzített, de a FlightLoggerben még nem látható igény helye le van zárva (H02, 9.6). `pairedRequestId`: rögzített
 * standby elméletnél a repülés, amellyel egy időben van (HJ-072); az elmélet ekkor is standbyként foglal.
 */
export function lockRecorded(env: PlanEnv, state: PlanState, e: Evaluation, pairedRequestId?: string): void {
  places(state).recordedIds.add(e.request.id)
  commit(env, state, e, 'instructor', pairedRequestId !== undefined, undefined, { recorded: true, ...(pairedRequestId !== undefined ? { pairedRequestId } : {}) })
}
