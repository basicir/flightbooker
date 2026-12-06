import type { RecordingStatus, WeekPlan } from '@core/draft/weekPlan'
import { awaitingDecision } from '@core/flImport/importBookings'
import type { BookedInFlightLogger, PlannedTeam, PlanResult, Proposal, Slot, TeamUnit } from '@core/model/planning'
import { toMs } from '@core/time/zoned'
import { flightLoggerGaps, recordingStateOf, type RecordingState } from '../../recordingState'

/** A rögzítési lista tételei és állapotuk (refaktor-terv 5.7): tiszta számítás, megjelenítés nélkül. */

/** A rögzített, de a FlightLoggerben azóta lemondott tétel (9.6): nincs mit átírni vagy újra felvinni. */
export const LAPSED_NOTE =
  'A FlightLoggerben lemondták ezt a foglalást, ezért a program nem veszi fel újra magától. Fent, a „Javasolt változtatások” között döntsd el: újratervezés vagy halasztás.'

/** A rögzített, de a FlightLoggerben nem található tétel (9.6, FLI-18): nem lesz magától újra felviendő. */
export const GONE_NOTE =
  'A legutóbbi frissítés szerint ez a foglalás nincs meg a FlightLoggerben, ezért a program nem veszi fel újra magától. Fent, a „Javasolt változtatások” között döntsd el: újratervezés, halasztás, vagy megvan és marad.'

/**
 * Importálás előtt friss adat kell (ADT-08, HJ-050): ennél régebbi adatnál a „Mind a FlightLoggerbe”
 * előbb frissít, hogy a csomagba csak az kerüljön, ami a FlightLoggerben még nincs meg.
 */
export const IMPORT_FRESH_MS = 15 * 60_000

/** A (még) hatás nélküli köztes állapotok jelzése (a párosítás az M5-ben jön). */
export const OTHER_STATUS: Partial<Record<RecordingStatus, string>> = { checked: 'ellenőrzött', different: 'eltérő' }

export type Tone = 'neutral' | 'info' | 'warn' | 'danger' | 'ok'

/** Egy sor állapota: szöveges címke (nem csak szín), és hogy van-e még teendő vele. */
export interface RowStatus {
  readonly label: string
  readonly tone: Tone
  readonly open: boolean
}

export const STATUS = {
  toCreate: { label: 'felviendő', tone: 'info', open: true },
  done: { label: '✓ rögzítve', tone: 'ok', open: false },
  inFlightLogger: { label: '✓ a FlightLoggerben', tone: 'ok', open: false },
  move: { label: 'áthelyezendő', tone: 'warn', open: true },
  rebook: { label: 'áthelyezendő, új foglalással', tone: 'warn', open: true },
  resized: { label: 'átírandó', tone: 'warn', open: true },
  lapsed: { label: 'a FlightLoggerben lemondták', tone: 'danger', open: true },
  gone: { label: 'nincs meg a FlightLoggerben', tone: 'danger', open: true },
  cancel: { label: 'lemondandó', tone: 'warn', open: true },
  takeOut: { label: 'közös foglalás: kézi teendő', tone: 'warn', open: true },
  cancelled: { label: '✓ lemondva', tone: 'ok', open: false },
  takenOut: { label: '✓ elvégezve', tone: 'ok', open: false },
  dilemma: { label: 'dilemmára vár', tone: 'warn', open: true },
} as const satisfies Record<string, RowStatus>

/**
 * A lista tételei időrendben (9.6). A tervezett tételek és a FlightLoggerben már meglévők egy időrendben; a foglalási
 * tervbe tett lemondások (9.7) a FlightLogger-foglalás napján teendők. A közös briefing csapat tagjai
 * FlightLogger-foglalásonként (pár vagy egyéni) egy tételben, a repülés sorrendjében (KBR-09). Visszaadja a nyitott
 * dilemmára váró igényeket is.
 */
export function buildRows(result: PlanResult): { readonly rows: Row[]; readonly undecided: ReturnType<typeof awaitingDecision> } {
  const unitOf = new Map<string, { readonly team: PlannedTeam; readonly unit: TeamUnit }>()
  for (const t of result.teams) if (t.state === 'placed') for (const u of t.units) for (const id of u.requestIds) unitOf.set(id, { team: t, unit: u })
  const seenUnits = new Set<string>()
  const proposalRows: Row[] = []
  // A nyitott dilemmára váró igény ideiglenes helyen van; az import kihagyja (HJ-070).
  const undecided = awaitingDecision(result)
  for (const p of result.proposals) {
    if (undecided.has(p.requestId)) {
      proposalRows.push({ kind: 'waiting', p, start: p.slot.start })
      continue
    }
    const tu = unitOf.get(p.requestId)
    const unitMembers = tu ? tu.unit.requestIds.map((id) => result.proposals.find((x) => x.requestId === id)).filter((x): x is Proposal => x !== undefined) : []
    // Az áthelyezendő csapatfoglalás egy tételben, ha minden tagja a FlightLoggerben átírandó (KBR-11).
    const allChanged = unitMembers.length > 0 && unitMembers.every((x) => x.change)
    if (!tu || (p.change && !allChanged)) {
      proposalRows.push({ kind: 'proposal', p, start: p.slot.start })
      continue
    }
    const key = tu.unit.requestIds.join('+')
    if (seenUnits.has(key)) continue
    seenUnits.add(key)
    // A tétel ideje a FlightLogger-foglalásé (a csapat kezdete), mint a többi tételnél (HJ-066).
    if (allChanged) proposalRows.push({ kind: 'unitChange', team: tu.team, unit: tu.unit, members: unitMembers, start: unitMembers[0]!.slot.start })
    else proposalRows.push({ kind: 'unit', team: tu.team, unit: tu.unit, members: unitMembers.filter((x) => !x.change), start: unitMembers[0]!.slot.start })
  }
  const rows: Row[] = [
    ...proposalRows,
    ...result.recordedInFlightLogger.map((b): Row => ({ kind: 'booked', b, start: b.slot.start })),
    ...result.plannedCancels.map((c): Row => ({ kind: 'cancel', c, start: c.slot.start })),
    // Az elengedett foglalás a régi helyén látszik, amíg a Dilemmáknál el nem dől, hová kerül.
    ...result.plannedMoves
      .filter((m) => !result.proposals.some((p) => p.requestId === m.requestId))
      .flatMap((m): Row[] => (m.from ? [{ kind: 'released', m, from: m.from, start: m.from.start }] : [])),
  ].sort((a, b) => toMs(a.start) - toMs(b.start) || flightOrder(a) - flightOrder(b))
  return { rows, undecided }
}

/** A tételek állapota a tervezet rögzítési jelöléseiből és a FlightLogger friss adatából. */
export function recordingStatusOf(result: PlanResult, weekPlan: WeekPlan) {
  // A tervbe tett áthelyezés a FlightLoggerben még elvégzendő, akkor is, ha az igény rögzített volt.
  const statusOf = (p: Proposal): RecordingStatus => (p.change ? 'planned' : (weekPlan.recording[p.requestId] ?? 'planned'))
  // A rögzített, de a FlightLoggerben azóta lemondott vagy nem található tétel nem átírandó, hanem döntésre vár.
  const gaps = flightLoggerGaps(result, weekPlan)
  const stateOf = (p: Proposal): RecordingState => recordingStateOf(p, weekPlan, gaps)
  const proposalStatus = (p: Proposal): RowStatus => {
    if (p.change) return p.change.shared || p.change.rebook ? STATUS.rebook : STATUS.move
    const state = stateOf(p)
    return state === 'cancelled' ? STATUS.lapsed : state === 'missing' ? STATUS.gone : state === 'resized' ? STATUS.resized : state === 'done' ? STATUS.done : STATUS.toCreate
  }
  const rowStatus = (row: Row): RowStatus => {
    switch (row.kind) {
      case 'booked':
        return STATUS.inFlightLogger
      case 'cancel':
        return row.c.done ? (row.c.shared ? STATUS.takenOut : STATUS.cancelled) : row.c.shared ? STATUS.takeOut : STATUS.cancel
      case 'released':
      case 'waiting':
        return STATUS.dilemma
      case 'unitChange':
        return STATUS.move
      case 'unit': {
        const states = row.members.map(stateOf)
        return states.includes('cancelled')
          ? STATUS.lapsed
          : states.includes('missing')
            ? STATUS.gone
            : states.includes('resized')
              ? STATUS.resized
              : states.every((s) => s === 'done')
                ? STATUS.done
                : STATUS.toCreate
      }
      case 'proposal':
        return proposalStatus(row.p)
    }
  }
  return { statusOf, proposalStatus, rowStatus }
}

export type RecordingStatusFns = ReturnType<typeof recordingStatusOf>

/** Az állás: a nyitott tételek állapotcímkénként, és hány tétel kész. */
export function openCounts(rows: readonly Row[], rowStatus: (row: Row) => RowStatus) {
  const counted = rows
  const openByLabel = new Map<string, { readonly status: RowStatus; n: number }>()
  for (const r of counted) {
    const s = rowStatus(r)
    if (!s.open) continue
    const entry = openByLabel.get(s.label)
    if (entry) entry.n++
    else openByLabel.set(s.label, { status: s, n: 1 })
  }
  const openTotal = [...openByLabel.values()].reduce((n, x) => n + x.n, 0)
  const doneTotal = counted.length - openTotal
  return { counted, openByLabel, openTotal, doneTotal }
}

/** A nyitott dilemmára váró igények, és közülük hány nincs a listán (HJ-067, HJ-070). */
export function waitingSplit(rows: readonly Row[], undecided: Iterable<string>) {
  // A még nyitott dilemmák igényei (HJ-067, HJ-070): a hét ezen része nincs a listán, vagy ideiglenes helyen vár.
  const listed = new Set(rows.flatMap((r) => (r.kind === 'proposal' ? [r.p.requestId] : r.kind === 'unit' || r.kind === 'unitChange' ? r.members.map((m) => m.requestId) : r.kind === 'released' ? [r.m.requestId] : r.kind === 'waiting' ? [r.p.requestId] : [])))
  const waiting = [...undecided]
  const waitingOff = waiting.filter((id) => !listed.has(id)).length
  return { waiting, waitingOff }
}

/**
 * A nyitott dilemmák jelzése a rögzítési listán (HJ-067): a hét egy része még nincs a listán (például „nincs hely”), vagy
 * ideiglenes helyen vár a döntésre (a verseny nyertese és vesztese); ezeket az import kihagyja (FLI-19, HJ-070).
 */
export function dilemmaWaitText(off: number, on: number): string {
  if (on === 0) return `${off} igény még dilemmára vár, nincs a listán.`
  if (off === 0) return `${on} igény még dilemmára vár, ideiglenes helyen; az import addig kihagyja.`
  return `${off + on} igény még dilemmára vár: ${off} nincs a listán, ${on} ideiglenes helyen (az import addig kihagyja).`
}

/** Azonos kezdésű tételeknél (egy csapat foglalásai) a repülés sorrendje dönt (KBR-09, HJ-066). */
export function flightOrder(row: Row): number {
  return row.kind === 'unit' || row.kind === 'unitChange' ? toMs(row.unit.flightStart) : toMs(row.start)
}

export type Row =
  | { readonly kind: 'proposal'; readonly p: Proposal; readonly start: string }
  | { readonly kind: 'unit'; readonly team: PlannedTeam; readonly unit: TeamUnit; readonly members: readonly Proposal[]; readonly start: string }
  | { readonly kind: 'unitChange'; readonly team: PlannedTeam; readonly unit: TeamUnit; readonly members: readonly Proposal[]; readonly start: string }
  | { readonly kind: 'booked'; readonly b: BookedInFlightLogger; readonly start: string }
  | { readonly kind: 'cancel'; readonly c: PlanResult['plannedCancels'][number]; readonly start: string }
  /** Nyitott dilemmára váró igény ideiglenes helyen (HJ-070); az import kihagyja. */
  | { readonly kind: 'waiting'; readonly p: Proposal; readonly start: string }
  /** Újratervezésre elengedett foglalás, amelynek a motor még nem talált helyet (dilemma vár rá). */
  | { readonly kind: 'released'; readonly m: PlanResult['plannedMoves'][number]; readonly from: Slot; readonly start: string }
