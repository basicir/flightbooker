import type { PlanEnv } from '../env'
import { crowdedStandbys } from '../helpers'
import { lockRecorded, recordInFlightLogger, type PlanState } from '../state'

/**
 * 0. A FlightLoggerben már meglévő igények (H02, 9.6).
 */
export function placeRecorded(env: PlanEnv, state: PlanState): void {
  const { input, linked, ctx, byId } = env
  // A rögzített standby elmélet (SZB-15, HJ-072) a repülésével egy időben marad: a repülésnek nem ütközés.
  const standbys = crowdedStandbys(input.decisions)
  const standbyBookings = new Map<string, Set<string>>()
  for (const l of linked.links) {
    const d = standbys.get(l.requestId)
    if (!d || !byId.has(l.requestId)) continue
    const set = standbyBookings.get(d.pairedRequestId) ?? new Set<string>()
    set.add(l.bookingId)
    standbyBookings.set(d.pairedRequestId, set)
  }
  if (standbyBookings.size > 0) ctx.setStandbyBookings(standbyBookings)
  // Amit az oktató már felvitt a FlightLoggerbe (rögzítettnek jelölte, vagy a növendék és a
  // feladat alapján felismerhető), azt a motor nem tervezi újra: a FlightLogger-foglalás foglalja
  // a helyét. A rögzített, de még le nem hozott (vagy hiányzó) igény helye le van zárva.
  for (const l of linked.links) {
    if (!byId.has(l.requestId)) continue
    recordInFlightLogger(state, { requestId: l.requestId, bookingId: l.bookingId, slot: l.slot, ...(l.recorded ? {} : { detected: true }), ...(l.moved ? { moved: true } : {}) })
  }
  for (const r of [...linked.pending, ...linked.missing].sort((a, b) => a.requestId.localeCompare(b.requestId))) {
    const request = byId.get(r.requestId)
    if (!request) continue
    // A rögzítés óta váltott feladat (időtartam) a lezárt hely hosszát is igazítja.
    const e = ctx.evaluate(request, ctx.timesOfRecorded(request, r.slot), 'forced')!
    lockRecorded(env, state, e, standbys.get(request.id)?.pairedRequestId)
  }
  // A FlightLogger-jelölt igények (9.7) rendes tervezett tételek: a döntéseik (a javasolt hely,
  // illetve a halasztás) érvényesek, és a motor ugyanúgy tervezi őket; a régi hely nem foglal.
}
