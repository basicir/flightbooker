import type { BookingRequest, Slot } from '../../model/planning'
import { linkBookings, withoutSuperseded, type LinkResult, type PlannedChange } from '../bookingLink'
import { PlanningContext } from '../context'
import type { PlanInput } from '../plan'
import { activeTeams, type ActiveTeam } from '../teams'

/**
 * A tervezési futás csak olvasható környezete (refaktor-terv 3.1): a bemenetből a futás elején egyszer
 * számolt adatok – a FlightLogger-párosítás, a tervezési kontextus, az igények és a közös briefing
 * csapatok. A mezők a futás alatt nem cserélődnek; a `ctx` maga állapotot tart (elhelyezések,
 * gyorsítótárak), a környezet csak a hivatkozását adja.
 */
export interface PlanEnv {
  readonly input: PlanInput
  /** A szigorúan újranézendő döntések sorszámai (HJ-008, HJ-055). */
  readonly firm: ReadonlySet<number>
  /** A FlightLogger-foglalások párosítása (9.6). */
  readonly linked: LinkResult
  readonly ctx: PlanningContext
  /** Az igények azonosító szerint rendezve. */
  readonly requests: readonly BookingRequest[]
  readonly byId: ReadonlyMap<string, BookingRequest>
  /** A közös briefing csapatok (KBR-01, KBR-05) és a figyelmeztetéseik. */
  readonly teamSetup: ReturnType<typeof activeTeams>
  readonly teamsById: ReadonlyMap<string, ActiveTeam>
  /** Igényenként a csapata (a FlightLoggerben lévő tagoké is). */
  readonly teamOf: ReadonlyMap<string, string>
  /** A csapat repülései közti csere ideje (perc). */
  readonly swapMinutes: number
}

/**
 * A halasztott igények a döntések szerint. A rögzítettekre a döntés nem hat, kivéve ha a
 * FlightLogger-foglalásuk jelölést kapott a foglalási tervben (lemondás vagy áthelyezés, 9.7):
 * akkor a foglalás már nem az övék, a halasztás érvényes (és a közös briefing csapatból is
 * kimaradnak, KBR-05).
 */
export function deferredRequestIds(input: Pick<PlanInput, 'decisions' | 'recorded' | 'changes'>): Set<string> {
  const recorded = new Set((input.recorded ?? []).map((r) => r.requestId))
  const released = new Set((input.changes ?? []).map((c) => c.requestId))
  return new Set(input.decisions.filter((d) => d.kind === 'defer' && (!recorded.has(d.requestId) || released.has(d.requestId))).map((d) => d.requestId))
}

/**
 * Az érvényes FlightLogger-jelölések: a lemondás csak halasztott igénynél áll (ha a halasztást
 * visszavonták, a foglalás marad, ahol van); az áthelyezendő foglalás igényének halasztása
 * (például az újratervezés utáni dilemmában) lemondás.
 */
export function effectiveChanges(input: Pick<PlanInput, 'changes' | 'decisions'>): PlannedChange[] {
  const deferredIds = new Set(input.decisions.filter((d) => d.kind === 'defer').map((d) => d.requestId))
  return (input.changes ?? []).flatMap((c): PlannedChange[] => {
    if (c.kind === 'cancel') return deferredIds.has(c.requestId) ? [c] : []
    return deferredIds.has(c.requestId) ? [{ kind: 'cancel', requestId: c.requestId, bookingId: c.bookingId }] : [c]
  })
}

/** A futás környezete; a `ctx` a csapatokkal és a feladatsorrenddel együtt itt áll fel. */
export function createPlanEnv(input: PlanInput, firm: ReadonlySet<number>): PlanEnv {
  // A FlightLogger-foglalások párosítása (9.6): a már lefoglalt igény nem kerül újra tervbe.
  const deferredIds = deferredRequestIds(input)
  const linked = linkBookings({ snapshot: input.snapshot, requests: input.requests, recorded: input.recorded ?? [], deferred: deferredIds, changes: effectiveChanges(input), exported: input.exported ?? [] })
  const ctx = new PlanningContext(withoutSuperseded(input.snapshot, linked.superseded), input.settings, input.requests, input.options)
  const requests = [...input.requests].sort((a, b) => a.id.localeCompare(b.id))
  const byId = new Map(requests.map((r) => [r.id, r]))

  // Közös briefing csapatok (KBR-01, KBR-05): a halasztott és az ezen a héten egyénileg tervezett
  // tag kimarad; a FlightLoggerben lévő (vagy rögzített) tag a csapat kezdését adja.
  const teamOff = new Set(input.decisions.filter((d) => d.kind === 'teamOff').map((d) => d.requestId))
  const recordedPlaces = new Map<string, { slot: Slot; bookingId?: string }>()
  for (const l of linked.links) recordedPlaces.set(l.requestId, { slot: l.slot, bookingId: l.bookingId })
  for (const r of [...linked.pending, ...linked.missing]) recordedPlaces.set(r.requestId, { slot: r.slot })
  const teamSetup = activeTeams({ requests, settings: input.settings, excluded: new Set([...deferredIds, ...teamOff]), recorded: recordedPlaces })
  const teamsById = new Map(teamSetup.teams.map((t) => [t.id, t]))
  const teamOf = new Map<string, string>()
  const teamBookings = new Map<string, Set<string>>()
  for (const t of teamSetup.teams) {
    for (const m of t.members) teamOf.set(m.id, t.id)
    for (const r of t.recorded) {
      teamOf.set(r.request.id, t.id)
      if (r.bookingId) teamBookings.set(t.id, new Set([...(teamBookings.get(t.id) ?? []), r.bookingId]))
    }
  }
  ctx.setTeams(teamOf, teamBookings)
  ctx.setSequences(input.sequences ?? [], linked.links)
  return { input, firm, linked, ctx, requests, byId, teamSetup, teamsById, teamOf, swapMinutes: input.settings.defaults.teamSwapMinutes }
}
