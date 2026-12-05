import type { BookedInFlightLogger, BookingRequest, Decision, DecisionIssue, Dilemma, Proposal, UnplacedRequest } from '../../model/planning'
import type { Evaluation, Times } from '../context'
import type { ActiveTeam, TeamLayout } from '../teams'
import type { PlanEnv } from './env'
import { keepFor } from './helpers'

/** Egy elhelyezett igény a futás közben. */
export interface Placed {
  readonly evaluation: Evaluation
  readonly decidedBy: Proposal['decidedBy']
  readonly standby: boolean
  dilemmaId?: string
  readonly recorded?: boolean
  readonly pairedRequestId?: string
}

type AssignDecision = Extract<Decision, { kind: 'assign' }>
type StandbyDecision = Extract<Decision, { kind: 'standby' }>

/**
 * A tervezési futás menet közbeni állapota (refaktor-terv 3.1): a gyűjtemények, amelyeket a lépések
 * (0–5.) közösen írnak és olvasnak, egy helyen. A gyűjtemények maguk nem cserélődnek, csak a
 * tartalmuk változik. Az ellenőrzött műveletek és az invariánsok a 3.4-ben jönnek.
 */
export interface PlanState {
  /** Az elhelyezett igények (a standby döntéseké a `standbys`-ban). */
  readonly placed: Map<string, Placed>
  readonly deferred: Set<string>
  /** Az oktatói döntések kommentjei igényenként. */
  readonly comments: Map<string, string>
  /** A döntéssel kerülendő helyek igényenként. */
  readonly avoided: Map<string, Times[]>
  /** Igények, amelyek mellé nem kell standby elmélet. */
  readonly noStandby: Set<string>
  readonly dilemmas: Dilemma[]
  readonly unplaced: UnplacedRequest[]
  /** A nem alkalmazható döntések (TRV-12). */
  readonly issues: DecisionIssue[]
  /** A mohó körből kimaradó igények (fix ütközés vesztese, el nem helyezett csapat tagja). */
  readonly blockedFromLoop: Set<string>
  readonly recordedInFlightLogger: BookedInFlightLogger[]
  /** A FlightLoggerben már meglévő (vagy rögzített) igények (H02, 9.6): a motor nem tervezi őket. */
  readonly recordedIds: Set<string>
  /** Az elhelyezett csapatok elrendezése (a rögzítési listához, KBR-09). */
  readonly teamLayouts: Map<string, TeamLayout>
  /** Csapatdöntések tagonként, a döntés sorszámával (KBR-07). */
  readonly teamDecisions: Map<string, Map<string, { index: number; decision: AssignDecision }>>
  /** A vállalt figyelmeztetéses döntések: a mohó kör után kerülnek a tervbe (LIM-02, 8.4). */
  readonly acceptedLater: Array<{ index: number; decision: AssignDecision; request: BookingRequest }>
  /** Ideiglenes ellenőrzéssel megállt kézi döntések (HJ-008: saját motorpróba, HJ-055: gépóra-keret). */
  readonly provisional: Map<string, { readonly index: number; readonly accepted: boolean; readonly runUp: boolean; readonly budget: boolean }>
  /** A standby döntések: a párosított repülés végső helyéhez igazodnak (4. lépés). */
  readonly standbyDecisions: Array<{ index: number; decision: StandbyDecision; request: BookingRequest }>
  /** Az elhelyezett standby elméletek (SZB-15). */
  readonly standbys: Array<{ evaluation: Evaluation; decidedBy: Proposal['decidedBy']; pairedRequestId: string; comment?: string }>
  /** Igényenként a vizsgált kezdések és erőforrások (a mohó kör gyorsítótára). */
  readonly anchorCache: Map<string, number[]>
  readonly resourceCache: Map<string, Array<{ resourceId?: string; classroomId?: string }>>
}

export function createPlanState(): PlanState {
  return {
    placed: new Map(),
    deferred: new Set(),
    comments: new Map(),
    avoided: new Map(),
    noStandby: new Set(),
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
    standbys: [],
    anchorCache: new Map(),
    resourceCache: new Map(),
  }
}

/** Az igény a helyére kerül: a kontextusban is, és az elhelyezettek közé. */
export function commit(env: PlanEnv, state: PlanState, e: Evaluation, decidedBy: Proposal['decidedBy'], standby: boolean, dilemmaId?: string, extra: { recorded?: boolean } = {}): void {
  env.ctx.place({ request: e.request, times: e.times, standby, keep: keepFor(e.request, decidedBy) })
  state.placed.set(e.request.id, { evaluation: e, decidedBy, standby, ...(dilemmaId ? { dilemmaId } : {}), ...(extra.recorded ? { recorded: true } : {}) })
}

/** A csapat tagjai a közös elrendezés szerinti helyükre kerülnek (KBR-07, KBR-09); a kontextusban már ott vannak. */
export function keepTeam(state: PlanState, team: ActiveTeam, layout: TeamLayout, evaluations: readonly Evaluation[], decidedBy: Proposal['decidedBy']): void {
  team.members.forEach((m, i) => state.placed.set(m.id, { evaluation: evaluations[i]!, decidedBy, standby: false }))
  state.teamLayouts.set(team.id, layout)
}
