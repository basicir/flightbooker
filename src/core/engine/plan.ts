import type { Settings } from '../config/schema'
import type {
  BookingRequest,
  Decision,
  PlannedTeam,
  PlanResult,
  PlanWarning,
  Slot,
} from '../model/planning'
import type { Snapshot } from '../model/snapshot'
import { addDays, localToMs, toIso, toMs } from '../time/zoned'
import type { PlannedChange, RecordedEntry } from './bookingLink'
import { hoursText, type PlanOptions } from './context'
import { teamUnits } from './teams'
import { createPlanEnv } from './pipeline/env'
import { createPlanState } from './pipeline/state'
import { placeRecorded } from './pipeline/stages/recorded'
import { applyDecisions, placeAcceptedLater } from './pipeline/stages/decisions'
import { applyTeamDecisions } from './pipeline/stages/teamDecisions'
import { resolveFixedConflicts } from './pipeline/stages/fixedTimes'
import { buildProposals, finalPlacements, unfirmDecisions } from './pipeline/stages/proposals'
import { applyStandbyDecisions, offerStandbys } from './pipeline/stages/standby'
import { placeByTiers } from './pipeline/stages/tiers'
import {
  orderDilemmas,
} from './pipeline/helpers'

/**
 * A foglalási motor (7. és 9. fejezet). Egyetlen determinisztikus, tiszta függvény:
 * a dilemmák élő frissítése (TRV-08), a döntés visszavonása (TRV-12) és a hét közbeni
 * újratervezés (TRV-18) mind ugyanennek a függvénynek az újrafuttatása más döntéslistával.
 *
 * Mohó elhelyezés: mindig a legnehezebben elhelyezhető igény kerül sorra (7.1), a
 * legjobb helyére. Ha egy másik igény ugyanazt a helyet akarja, és a súlyozott előny a
 * dilemma-küszöb alatt van, dilemma keletkezik (9.1); az ajánlás ideiglenesen elhelyeződik,
 * hogy a további tervezés következetes maradjon.
 *
 * A szövegekben a `«req:ID»` jelölőt a felület cseréli a növendék nevére és a feladatra.
 */

export interface PlanInput {
  readonly snapshot: Snapshot
  readonly settings: Settings
  readonly requests: readonly BookingRequest[]
  readonly decisions: readonly Decision[]
  /**
   * A rögzítési listán „rögzítve” jelölt igények a rögzítéskori helyükkel (H02). Ha a
   * FlightLoggerben már megvan a foglalás, az igény kimarad a tervezésből; ha még nincs
   * (a frissítés előtt), a hely le van zárva. A párosítás szabályai: `linkBookings`.
   */
  readonly recorded?: readonly RecordedEntry[]
  /**
   * FlightLogger-jelölések (9.7): az igénynek már van FlightLogger-foglalása, amelyet a terv
   * szerinti helyre át kell írni, vagy (halasztott igénynél) le kell mondani. Az igény rendes
   * tervezett tétel; a régi FlightLogger-hely nem foglal.
   */
  readonly changes?: readonly PlannedChange[]
  /**
   * Feladatsorrend (ELS-05): növendékenként az automatikus feladatú igények sorban
   * (`lectureSequences`). A motor időben is ezt a sorrendet tartja.
   */
  readonly sequences?: ReadonlyArray<readonly string[]>
  /** A FlightLogger-importba kiküldött új foglalások helye (FLI-08, `markExported`). */
  readonly exported?: ReadonlyArray<{ readonly requestId: string; readonly slot: Slot }>
  readonly options?: PlanOptions
}

// A bemenetből számolt halasztások és FlightLogger-jelölések (a figyelés és a felület is használja).
export { deferredRequestIds, effectiveChanges } from './pipeline/env'
// A figyelés és a felderítés is használja.
export { differences, orderDilemmas, warningSeverity } from './pipeline/helpers'

export function plan(input: PlanInput): PlanResult {
  // A kézi döntés saját motorpróbája (HJ-008) és gépóra-kerete (HJ-055) az 1. lépésben ideiglenes: mindkettő a mohó
  // körben később elhelyezett, korábbi repülésektől függ. Ha a végleges terv mellett sem tiszta (vállalt döntésnél:
  // tervbeli ütközés), a döntést szigorúan nézzük újra, ahogy a mag-idő előtt: így megdől, nem kerül ütközéssel vagy
  // a keretet túllépve a tervbe. Döntésenként legfeljebb egyszer, ezért véges.
  let firm = new Set<number>()
  for (;;) {
    const run = planOnce(input, firm)
    if (run.kind === 'done') return run.result
    firm = new Set([...firm, ...run.indexes])
  }
}

/** Egy tervezési futás eredménye, vagy a szigorúan újranézendő döntések indexei (HJ-008, HJ-055). */
type PlanRun = { readonly kind: 'done'; readonly result: PlanResult } | { readonly kind: 'firm'; readonly indexes: readonly number[] }

function planOnce(input: PlanInput, firm: ReadonlySet<number>): PlanRun {
  // A futás környezete (FlightLogger-párosítás, kontextus, igények, csapatok) és menet közbeni állapota (3.1).
  const env = createPlanEnv(input, firm)
  const { linked, ctx, requests, byId, teamSetup } = env
  const state = createPlanState()
  const { deferred, dilemmas, unplaced, issues, recordedInFlightLogger, teamLayouts } = state

  // 0. A FlightLoggerben már meglévő igények (H02, 9.6)
  placeRecorded(env, state)

  // 1. Oktatói döntések (TRV-06, TRV-12)
  applyDecisions(env, state)

  // 1b. Csapatdöntések (KBR-07)
  applyTeamDecisions(env, state)

  // 2. Fix időpontok ütközése (9.1)
  resolveFixedConflicts(env, state)

  // 2b–3. Elsőbbségi rétegek (ELS-02): csapatok, mohó elhelyezés, helyi javítás, ismétlő kör
  placeByTiers(env, state)

  // 3b. A vállalt figyelmeztetéses döntések (LIM-02, 8.4)
  placeAcceptedLater(env, state)

  // 4. Standby elmélet bizonytalan napra (SZB-15, E16): előbb a döntések, aztán az ajánlások
  applyStandbyDecisions(env, state)
  offerStandbys(env, state)

  // 5. Javaslatok: a végleges terv szerinti értékelésekkel. Az ideiglenes ellenőrzéssel megállt döntés, ha a végleges
  // terv mellett sem tiszta, szigorúan újra (HJ-008, HJ-055).
  const placedList = finalPlacements(env, state)
  const notFirm = unfirmDecisions(state, placedList)
  if (notFirm.length > 0) return { kind: 'firm', indexes: notFirm }
  const { proposals, completedMoves } = buildProposals(env, state, placedList)

  // Általános figyelmeztetések: régen repült növendék (NOV-08), hiányzó óraszám (ERF-05),
  // hiányzó ráérés és engedélyezett gép (A6, A10)
  const horizonEndMs = localToMs(addDays(ctx.horizonEnd, 1), 0, ctx.tz)
  const warnings: PlanWarning[] = []
  for (const s of input.settings.students) {
    if (!Object.hasOwn(input.snapshot.lastFlightAt, s.userId)) continue
    const last = input.snapshot.lastFlightAt[s.userId]
    const threshold = s.longNoFlyDays ?? input.settings.defaults.longNoFlyDays
    const days = last ? (ctx.nowMs - toMs(last)) / 86_400_000 : Number.POSITIVE_INFINITY
    // A héten a FlightLoggerben már lefoglalt (akár más oktatóval) repülés is számít.
    const flyingThisWeek =
      proposals.some((p) => p.slot.flightStart && byId.get(p.requestId)?.kind === 'flight' && byId.get(p.requestId)?.studentIds.includes(s.userId)) ||
      ctx.bookings.some((b) => b.participantIds.includes(s.userId) && b.resourceId !== undefined && ctx.resourceKind(b.resourceId) === 'aircraft' && toMs(b.end) > ctx.nowMs && toMs(b.start) < horizonEndMs)
    if (days >= threshold && !flyingThisWeek) {
      warnings.push({ kind: 'longNoFly', message: `Régen repült növendék: ${Number.isFinite(days) ? `${Math.floor(days)} napja` : 'még nem'} repült, és a héten nincs repülése.`, requestId: s.userId })
    }
  }
  const plannedStudents = [...new Set(requests.flatMap((r) => r.studentIds))].sort()
  for (const id of plannedStudents) {
    if ((input.snapshot.availabilities[id] ?? []).length === 0) {
      warnings.push({ kind: 'missingData', message: 'Nincs megadva ráérés a hétre: a motor szabadnak veszi.', requestId: id })
    }
  }
  for (const r of requests) {
    if (r.kind !== 'flight' || ctx.resourcesFor(r).length > 0) continue
    const sid = r.studentIds[0]!
    if (!warnings.some((w) => w.kind === 'missingData' && w.requestId === sid && w.message.startsWith('Nincs engedélyezett'))) {
      warnings.push({ kind: 'missingData', message: 'Nincs engedélyezett aktív repülőgép: a repülései nem tervezhetők (Beállítások → Növendékek).', requestId: sid })
    }
  }
  for (const a of input.snapshot.fleet) {
    if (a.disabled || ctx.resourceKind(a.id) !== 'aircraft') continue
    const entry = input.settings.aircraftHours[a.id]
    if (!entry || entry.date !== ctx.today) {
      warnings.push({ kind: 'staleData', message: `${a.callSign}: a mai kirepülhető idő még nincs megadva.` })
    }
    const outlook = ctx.maintenanceOutlook(a.id)
    const win = outlook?.projection.window
    if (outlook && win && win.start < horizonEndMs) {
      const { limits, projection } = outlook
      const kind = limits.type === undefined ? 'karbantartás (a fajtája nincs megadva, túlrepüléssel nem számoltam)' : `${limits.type} órás karbantartás`
      // Csak a saját foglalásokat számolja: másokéért nem a program felel (SZB-20).
      const existing = [...projection.blocked].filter((ref) => ref.startsWith('b:') && ctx.isOwnUsage(ref)).length
      warnings.push({
        kind: 'maintenanceDue',
        message:
          `${a.callSign}: a kirepülhető keret (${hoursText(limits.hoursUntilMaintenance)} + ${hoursText(limits.overflyHours)} óra túlrepülés, ${hoursText(limits.bufferHours)} óra pufferrel) a ${ctx.timeText(win.start)}-kor kezdődő repülésnél elfogy; ` +
          `${kind} miatt ${ctx.timeText(win.end)}-ig nem tervezek rá.` +
          (existing > 0 ? ` A FlightLoggerben ${existing} saját foglalásod esik erre az időre.` : ''),
      })
    }
  }

  warnings.push(...teamSetup.warnings)
  const teams: PlannedTeam[] = teamSetup.teams.map((t) => {
    const layout = teamLayouts.get(t.id)
    if (!layout) return { teamId: t.id, requestIds: [...t.recorded.map((r) => r.request.id), ...t.members.map((m) => m.id)], state: 'unplaced', units: [] }
    const units = teamUnits(layout)
    return { teamId: t.id, requestIds: units.flatMap((u) => u.requestIds), state: 'placed', start: toIso(layout.startMs), end: toIso(layout.endMs), units }
  })

  unplaced.sort((a, b) => a.requestId.localeCompare(b.requestId))
  const result: PlanResult = {
    proposals,
    dilemmas: orderDilemmas(dilemmas),
    unplaced,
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
  return { kind: 'done', result }
}
