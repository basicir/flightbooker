import type { Settings } from '../config/schema'
import type { BookingRequest, Decision, HardCode, PlanWarning, Proposal, Slot } from '../model/planning'
import type { Snapshot } from '../model/snapshot'
import type { LocalDate } from '../model/time'
import { civilTwilight } from '../time/solar'
import { localParts, localToMs } from '../time/zoned'
import { acceptedLimitsOf, PlanningContext, severityOf, type Evaluation, type ObstacleCode, type Times } from './context'
import { warningSeverity } from './plan'
import { activeTeams, layoutTeam, teamStarts, type ActiveTeam } from './teams'

/**
 * Időpont-felderítő a dilemmákhoz (9.2, TRV-16): egy igény minden lehetséges helyét
 * kiértékeli a kiszámolt terv mellett, hogy az oktató egy heti térképen lássa, hol szabad,
 * hol csak figyelmeztetéssel vagy felülbírálással fér be – és miért. Tiszta függvény: a
 * terv nem változik, csak a döntés (assign) rögzíti a választott helyet.
 *
 * Közös briefing csapat tagjánál (a javaslatnak csapata van) a térkép az egész csapatot nézi (KBR-08): minden tag
 * ugyanannyival tolódik, a vizsgált tag és a vele egy gépen lévő társai a választott gépre kerülnek, a többiek a saját
 * gépükön maradnak (mint a tervezet húzásánál). A hely állapota a tagok közül a legrosszabb, a pontja az átlaguk.
 *
 * Csapat-dilemmánál (`options.team`: a még helyet nem kapott csapat tagjai, KBR-07, HJ-083) a térkép a csapat közös
 * kezdését mutatja: a csapat elrendezése a motoréval azonos (`layoutTeam`), a választott gép a „fő gép”, amelyre minden
 * tag kerül, aki repülhet vele, a többiek az első engedélyezett gépükre. A döntés a csapatdöntés (`candidateDecisions`).
 */

export interface ExploreInput {
  readonly snapshot: Snapshot
  readonly settings: Settings
  readonly requests: readonly BookingRequest[]
  /** A kiszámolt terv javaslatai; a vizsgált igényé kivételével foglaltnak számítanak. */
  readonly proposals: readonly Proposal[]
  /** A tervezés tényleges pillanata (H20). */
  readonly now?: string
  /** Feladatsorrend (ELS-05), a terv bemenetéből: a térkép is ezt tartja. */
  readonly sequences?: ReadonlyArray<readonly string[]>
  /** A FlightLoggerben már lefoglalt igények helye (a sorrendhez). */
  readonly booked?: ReadonlyArray<{ readonly requestId: string; readonly slot: Slot; readonly bookingId?: string }>
}

/** `free`: tiszta hely; `warning`: jóváhagyással (limit, kettős foglalás, ráérés); `blocked`: csak felülbírálással. */
export type CandidateStatus = 'free' | 'warning' | 'blocked'

export interface SlotCandidate {
  readonly slot: Slot
  readonly date: LocalDate
  /** A fő rész (repülés, gépidő, elméleti óra) kezdete, helyi percekben. */
  readonly minutes: number
  /** Gép vagy terem azonosítója. */
  readonly placeId: string
  readonly status: CandidateStatus
  readonly hardCodes: readonly HardCode[]
  /** Minden, ami miatt a hely nem tiszta: a kizáró feltételek és a jóváhagyást kérők fajtája (HJ-088). */
  readonly obstacles: readonly ObstacleCode[]
  /** A felülbírálás súlya (0: nincs mit felülbírálni; ≤ 3: csak munkaidő vagy tiltott időszak). */
  readonly severity: number
  /** Megsértett kizáró feltételek: csak felülbírálással foglalható. */
  readonly overrides: readonly string[]
  /** Jóváhagyást igénylő figyelmeztetések (limit, kettős foglalás, ráérés). */
  readonly approvals: readonly string[]
  /** A limit-túllépések szabályai: a hely vállalásakor a döntés ezeket vállalja (HJ-012). */
  readonly acceptedLimits: readonly string[]
  /** Súlyozott pont 0 és 100 között. */
  readonly score: number
  /** A jóváhagyást kérő figyelmeztetések súlya, a motorral azonos mérce szerint (`warningSeverity`, H22, HJ-060). */
  readonly warningLevel: number
  /** Csapat-dilemmánál (HJ-083): a csapat azonosítója és a tagok helye (a `slot.start` a közös kezdés). */
  readonly teamId?: string
  readonly team?: ReadonlyArray<{ readonly requestId: string; readonly slot: Slot }>
}

export interface SlotGrid {
  readonly days: readonly LocalDate[]
  readonly fromMinutes: number
  readonly toMinutes: number
  readonly stepMinutes: number
  readonly candidates: readonly SlotCandidate[]
  /** A motor rácson kívüli kezdései (szürkülethez, résekhez igazítva). */
  readonly offGrid: readonly SlotCandidate[]
  /** A legjobb néhány hely: szabad, majd figyelmeztetéses, majd a legkevesebb akadályú. */
  readonly best: readonly SlotCandidate[]
  /** Polgári szürkület a bázisrepülőtéren (UTC ms), napi bontásban. */
  readonly twilight: Readonly<Record<LocalDate, { readonly dawn?: number; readonly dusk?: number }>>
}

export interface SlotExplorer {
  readonly request: BookingRequest
  /** Az igényhez használható gépek vagy termek (NOV-03, ERF-07). */
  readonly places: readonly string[]
  readonly timezone: string
  grid(options?: { readonly fromMinutes?: number; readonly toMinutes?: number; readonly stepMinutes?: number }): SlotGrid
  /** Egy adott kezdés kiértékelése (finomhangoláshoz). */
  at(date: LocalDate, minutes: number, placeId: string): SlotCandidate
}

const APPROVAL: ReadonlySet<PlanWarning['kind']> = new Set(['limitExceeded', 'doubleBooking', 'outsideAvailability'])
const STATUS_RANK: Readonly<Record<CandidateStatus, number>> = { free: 0, warning: 1, blocked: 2 }

/** Rendezés: jobb státusz, enyhébb és kevesebb akadály, enyhébb figyelmeztetés (HJ-060), magasabb pont, korábbi időpont. */
export function compareCandidates(a: SlotCandidate, b: SlotCandidate): number {
  return (
    STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
    a.severity - b.severity ||
    a.warningLevel - b.warningLevel ||
    a.hardCodes.length - b.hardCodes.length ||
    b.score - a.score ||
    a.slot.start.localeCompare(b.slot.start) ||
    a.placeId.localeCompare(b.placeId)
  )
}

/** A térkép jelöltjének döntése: egy igény elhelyezése, csapat-dilemmánál a csapat minden tagjáé (KBR-07, HJ-083). */
export function candidateDecisions(c: SlotCandidate, requestId: string): Decision[] {
  const accept = { acceptWarnings: c.status !== 'free', ...(c.status !== 'free' ? { acceptedLimits: c.acceptedLimits } : {}) }
  if (c.team && c.teamId !== undefined) return c.team.map((m) => ({ kind: 'assign', requestId: m.requestId, slot: m.slot, ...accept, team: c.teamId }))
  return [{ kind: 'assign', requestId, slot: c.slot, ...accept }]
}

export function createSlotExplorer(input: ExploreInput, requestId: string, options: { readonly team?: readonly string[] } = {}): SlotExplorer | undefined {
  const request = input.requests.find((r) => r.id === requestId)
  if (!request) return undefined
  const ctx = new PlanningContext(input.snapshot, input.settings, input.requests, input.now ? { now: input.now } : {})
  ctx.setSequences(input.sequences ?? [], input.booked ?? [])
  const byId = new Map(input.requests.map((r) => [r.id, r]))
  const swapMinutes = input.settings.defaults.teamSwapMinutes
  // Csapat-dilemma (HJ-083): a csapat a motor szabálya szerint, a FlightLoggerben már lévő tagjaival együtt.
  const dilemmaTeam = options.team ? teamOfDilemma(input, request, options.team) : undefined
  if (options.team && !dilemmaTeam) return undefined
  if (dilemmaTeam) ctx.setTeams(dilemmaTeam.teamOf, dilemmaTeam.bookings)
  const own = dilemmaTeam ? undefined : input.proposals.find((p) => p.requestId === requestId && !p.standby)
  const mates = own?.teamId !== undefined ? input.proposals.filter((p) => p.teamId === own.teamId && p.requestId !== requestId && !p.standby && byId.has(p.requestId)) : []
  const mateIds = new Set([...mates.map((p) => p.requestId), ...(dilemmaTeam?.team.members.map((m) => m.id) ?? [])])
  // A csapattársak nem ütköznek egymással (közös briefing, KBR-01): a kontextus tudja, kik egy csapat.
  if (mates.length > 0) ctx.setTeams(new Map([requestId, ...mateIds].map((id) => [id, own!.teamId!])))
  for (const p of input.proposals) {
    if (p.requestId === requestId || mateIds.has(p.requestId)) continue
    const other = byId.get(p.requestId)
    if (other) ctx.occupancy.place({ request: other, times: ctx.timesOfSlot(p.slot), standby: p.standby, ...(p.pairedRequestId ? { pairedRequestId: p.pairedRequestId } : {}) })
  }
  const isTheory = request.kind === 'theory'
  // Csapat-dilemmánál a tagok gépei: amelyre a legtöbb tag repülhet, előbb (mint a motor `resourceVariants`-ánál).
  const allowed = dilemmaTeam?.team.members.map((m) => ctx.catalog.resourcesFor(m).map((r) => r.resourceId).filter((id): id is string => id !== undefined)) ?? []
  const teamPlaces = (): string[] => {
    const counts = new Map<string, number>()
    for (const list of allowed) for (const id of list) counts.set(id, (counts.get(id) ?? 0) + 1)
    return [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)! || a.localeCompare(b))
  }
  const places = dilemmaTeam ? teamPlaces() : ctx.catalog.resourcesFor(request).map((r) => r.resourceId ?? r.classroomId!)

  const candidateOf = (e: Evaluation, placeId: string): SlotCandidate => {
    const local = localParts(e.times.flightStartMs, ctx.tz)
    const approvals = e.warnings.filter((w) => APPROVAL.has(w.kind)).map((w) => w.message)
    return {
      slot: ctx.slotOf(e.times, request),
      date: local.date,
      minutes: local.minutes,
      placeId,
      status: e.hardViolations.length > 0 ? 'blocked' : e.needsApproval ? 'warning' : 'free',
      hardCodes: e.hardCodes,
      obstacles: [...new Set([...e.hardCodes, ...e.approvalCodes])],
      severity: severityOf(e.hardCodes),
      overrides: [...new Set(e.hardViolations)],
      approvals: [...new Set(approvals)],
      acceptedLimits: acceptedLimitsOf(e.warnings),
      score: Math.round(e.weighted.score),
      warningLevel: warningSeverity(e),
    }
  }

  const evaluateAt = (anchorMs: number, placeId: string): SlotCandidate => {
    if (dilemmaTeam) return dilemmaAt(anchorMs, placeId)
    if (own && mates.length > 0) return teamAt(anchorMs, placeId)
    const times = ctx.timesAt(request, anchorMs, isTheory ? undefined : placeId, isTheory ? placeId : undefined)
    return candidateOf(ctx.evaluate(request, times, 'forced')!, placeId)
  }

  /** A csapat együtt a választott helyen: a vizsgált tag fő része `anchorMs`-kor kezdődik. */
  const teamAt = (anchorMs: number, placeId: string): SlotCandidate => {
    const ownTimes = ctx.timesOfSlot(own!.slot)
    const delta = anchorMs - ownTimes.flightStartMs
    const shift = (t: Times, resourceId: string | undefined): Times => ({
      ...t,
      startMs: t.startMs + delta,
      endMs: t.endMs + delta,
      flightStartMs: t.flightStartMs + delta,
      flightEndMs: t.flightEndMs + delta,
      resourceId,
    })
    const follows = (t: Times): boolean => t.resourceId !== undefined && t.resourceId === ownTimes.resourceId
    const members = [
      { request, times: shift(ownTimes, placeId) },
      ...mates.map((m) => {
        const t = ctx.timesOfSlot(m.slot)
        return { request: byId.get(m.requestId)!, times: shift(t, follows(t) ? placeId : t.resourceId) }
      }),
    ]
    return membersAt(members, placeId)
  }

  /** Csapat-dilemma: a csapat közös kezdése `startMs`, a fő gép `placeId` (HJ-083). */
  const dilemmaAt = (startMs: number, placeId: string): SlotCandidate => {
    const { team } = dilemmaTeam!
    const layout = layoutTeam(ctx, team, startMs, allowed.map((list) => (list.includes(placeId) ? placeId : list[0])), swapMinutes)
    const order = [request, ...team.members.filter((m) => m.id !== request.id)]
    const c = membersAt(order.map((m) => ({ request: m, times: layout.times.get(m.id)! })), placeId)
    const local = localParts(layout.startMs, ctx.tz)
    return { ...c, date: local.date, minutes: local.minutes, teamId: team.id, team: team.members.map((m) => ({ requestId: m.id, slot: ctx.slotOf(layout.times.get(m.id)!, m) })) }
  }

  /**
   * A csapat tagjai együtt a megadott időkkel: mindegyiket a helyére teszi, együtt újraértékeli (a limitben a társak is
   * benne vannak), majd leveszi. Az első tag a jelölt alapja; az állapot a legrosszabb, a pont az átlag.
   */
  const membersAt = (members: ReadonlyArray<{ readonly request: BookingRequest; readonly times: Times }>, placeId: string): SlotCandidate => {
    for (const m of members) ctx.occupancy.place({ request: m.request, times: m.times, standby: false })
    const evaluations = members.map((m) => ctx.reevaluate(m.request.id)!)
    for (const m of members) ctx.occupancy.unplace(m.request.id)
    const parts = evaluations.map((e) => candidateOf(e, placeId))
    const first = parts[0]!
    const union = <T>(pick: (c: SlotCandidate) => readonly T[]): T[] => [...new Set(parts.flatMap(pick))]
    const hardCodes = union((c) => c.hardCodes)
    const worst = parts.reduce((x, c) => (STATUS_RANK[c.status] > STATUS_RANK[x.status] ? c : x), first)
    return {
      ...first,
      status: worst.status,
      hardCodes,
      obstacles: union((c) => c.obstacles),
      severity: severityOf(hardCodes),
      overrides: union((c) => c.overrides),
      approvals: union((c) => c.approvals),
      acceptedLimits: union((c) => c.acceptedLimits).sort(),
      score: Math.round(evaluations.reduce((sum, e) => sum + e.weighted.score, 0) / evaluations.length),
      warningLevel: Math.max(...parts.map((c) => c.warningLevel)),
    }
  }

  return {
    request,
    places,
    timezone: ctx.tz,
    at: (date, minutes, placeId) => evaluateAt(localToMs(date, minutes, ctx.tz), placeId),
    grid: (options = {}) => {
      const fromMinutes = options.fromMinutes ?? 6 * 60
      const toMinutes = options.toMinutes ?? 22 * 60
      const stepMinutes = options.stepMinutes ?? 30
      const days = ctx.weekDays.filter((d) => d >= ctx.today)
      const candidates: SlotCandidate[] = []
      const seen = new Set<string>()
      for (const date of days) {
        for (let m = fromMinutes; m < toMinutes; m += stepMinutes) {
          const anchor = localToMs(date, m, ctx.tz)
          for (const placeId of places) {
            candidates.push(evaluateAt(anchor, placeId))
            seen.add(`${anchor}|${placeId}`)
          }
        }
      }
      // A legjobb helyek közé a motor saját jelöltjei is bekerülnek (szürkülethez, résekhez
      // igazított kezdések), amelyek a félórás rácson nincsenek rajta.
      const offGrid: SlotCandidate[] = []
      const base = dilemmaTeam ? teamStarts(ctx, dilemmaTeam.team, swapMinutes) : ctx.calendar.anchorsFor(request)
      for (const placeId of places) {
        const extra = isTheory || dilemmaTeam ? base : [...base, ...ctx.slots.gapAnchorsFor(request, placeId)]
        for (const anchor of extra) {
          if (seen.has(`${anchor}|${placeId}`)) continue
          seen.add(`${anchor}|${placeId}`)
          offGrid.push(evaluateAt(anchor, placeId))
        }
      }
      // Változatosság: előbb naponként a legjobb, utána a maradék helyek sorrendben.
      const best: SlotCandidate[] = []
      const taken = new Set<string>()
      const ranked = [...candidates, ...offGrid].filter((x) => !x.hardCodes.includes('past')).sort(compareCandidates)
      const usedDays = new Set<string>()
      for (const pass of [0, 1]) {
        for (const c of ranked) {
          if (best.length >= 5) break
          const key = `${c.date}|${c.minutes}`
          if (taken.has(key) || (pass === 0 && usedDays.has(c.date))) continue
          taken.add(key)
          usedDays.add(c.date)
          best.push(c)
        }
      }
      best.sort(compareCandidates)
      const airport = input.settings.airport
      const twilight = Object.fromEntries(days.map((d) => [d, airport ? civilTwilight(d, airport.latitude, airport.longitude) : {}]))
      return { days, fromMinutes, toMinutes, stepMinutes, candidates, offGrid, best, twilight }
    },
  }
}

/**
 * A csapat-dilemma csapata (HJ-083): a megadott, még helyet nem kapott tagok és a csapat FlightLoggerben már lévő tagjai, a
 * motor szabálya szerint (`activeTeams`). Ha a vizsgált igény nem a csapat elhelyezendő tagja, nincs csapat.
 */
function teamOfDilemma(input: ExploreInput, request: BookingRequest, ids: readonly string[]): { team: ActiveTeam; teamOf: Map<string, string>; bookings: Map<string, Set<string>> } | undefined {
  const teamId = request.briefingTeamId
  if (teamId === undefined) return undefined
  const wanted = new Set(ids)
  const sameTeam = new Set(input.requests.filter((r) => r.briefingTeamId === teamId).map((r) => r.id))
  const recorded = new Map((input.booked ?? []).filter((b) => sameTeam.has(b.requestId)).map((b) => [b.requestId, { slot: b.slot, ...(b.bookingId ? { bookingId: b.bookingId } : {}) }]))
  const requests = input.requests.filter((r) => sameTeam.has(r.id) && (wanted.has(r.id) || recorded.has(r.id)))
  const team = activeTeams({ requests, settings: input.settings, excluded: new Set(), recorded }).teams.find((t) => t.id === teamId)
  if (!team || !team.members.some((m) => m.id === request.id)) return undefined
  const teamOf = new Map([...team.members.map((m) => m.id), ...team.recorded.map((r) => r.request.id)].map((id) => [id, teamId]))
  const bookingIds = team.recorded.map((r) => r.bookingId).filter((id): id is string => id !== undefined)
  return { team, teamOf, bookings: new Map(bookingIds.length > 0 ? [[teamId, new Set(bookingIds)]] : []) }
}
