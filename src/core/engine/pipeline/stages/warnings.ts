import { missingAvailabilityNote } from '../../../model/availability'
import type { PlanWarning, Proposal } from '../../../model/planning'
import { addDays, localToMs, toMs } from '../../../time/zoned'
import { hoursText } from '../../context'
import type { PlanEnv } from '../env'

/**
 * Általános figyelmeztetések: régen repült növendék (NOV-08), hiányzó óraszám (ERF-05), hiányzó ráérés és
 * engedélyezett gép (A6, A10), a gépek kirepülhető kerete és karbantartása (ERF-04, SZB-20), végül a közös briefing
 * csapatok figyelmeztetései (KBR-05).
 */
export function planWarnings(env: PlanEnv, proposals: readonly Proposal[]): PlanWarning[] {
  const { input, ctx, requests, byId, teamSetup } = env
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
      ctx.existing.bookings.some((b) => b.participantIds.includes(s.userId) && b.resourceId !== undefined && ctx.catalog.resourceKind(b.resourceId) === 'aircraft' && toMs(b.end) > ctx.nowMs && toMs(b.start) < horizonEndMs)
    if (days >= threshold && !flyingThisWeek) {
      warnings.push({ kind: 'longNoFly', message: `Régen repült növendék: ${Number.isFinite(days) ? `${Math.floor(days)} napja` : 'még nem'} repült, és a héten nincs repülése.`, requestId: s.userId })
    }
  }
  // A le nem jött ráérés (HJ-076) az oktatónál is számít: a motor őt is szabadnak veszi. (Meg nem adott ráérés az
  // oktatónál nem figyelmeztetés: ő maga tervez.)
  const { instructorId } = input.snapshot
  if (requests.length > 0 && input.snapshot.availabilityFailed?.includes(instructorId)) {
    warnings.push({ kind: 'missingData', message: missingAvailabilityNote(input.snapshot, instructorId)!, requestId: instructorId })
  }
  const plannedStudents = [...new Set(requests.flatMap((r) => r.studentIds))].sort()
  for (const id of plannedStudents) {
    const note = missingAvailabilityNote(input.snapshot, id)
    if (note) warnings.push({ kind: 'missingData', message: note, requestId: id })
  }
  for (const r of requests) {
    if (r.kind !== 'flight' || ctx.catalog.resourcesFor(r).length > 0) continue
    const sid = r.studentIds[0]!
    if (!warnings.some((w) => w.kind === 'missingData' && w.requestId === sid && w.message.startsWith('Nincs engedélyezett'))) {
      warnings.push({ kind: 'missingData', message: 'Nincs engedélyezett aktív repülőgép: a repülései nem tervezhetők (Beállítások → Növendékek).', requestId: sid })
    }
  }
  for (const a of input.snapshot.fleet) {
    if (a.disabled || ctx.catalog.resourceKind(a.id) !== 'aircraft') continue
    const entry = input.settings.aircraftHours[a.id]
    if (!entry || entry.date !== ctx.today) {
      warnings.push({ kind: 'staleData', message: `${a.callSign}: a mai kirepülhető idő még nincs megadva.` })
    }
    const outlook = ctx.budget.maintenanceOutlook(a.id)
    const win = outlook?.projection.window
    if (outlook && win && win.start < horizonEndMs) {
      const { limits, projection } = outlook
      const kind = limits.type === undefined ? 'karbantartás (a fajtája nincs megadva, túlrepüléssel nem számoltam)' : `${limits.type} órás karbantartás`
      // Csak a saját foglalásokat számolja: másokéért nem a program felel (SZB-20).
      const existing = [...projection.blocked].filter((ref) => ref.startsWith('b:') && ctx.budget.isOwnUsage(ref)).length
      warnings.push({
        kind: 'maintenanceDue',
        message:
          `${a.callSign}: a kirepülhető keret (${hoursText(limits.hoursUntilMaintenance)} + ${hoursText(limits.overflyHours)} óra túlrepülés, ${hoursText(limits.bufferHours)} óra pufferrel) a ${ctx.calendar.timeText(win.start)}-kor kezdődő repülésnél elfogy; ` +
          `${kind} miatt ${ctx.calendar.timeText(win.end)}-ig nem tervezek rá.` +
          (existing > 0 ? ` A FlightLoggerben ${existing} saját foglalásod esik erre az időre.` : ''),
      })
    }
  }

  warnings.push(...teamSetup.warnings)
  return warnings
}
