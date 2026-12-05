import type { PlanEnv } from '../env'
import { commit, type PlanState } from '../state'

/**
 * 0. A FlightLoggerben már meglévő igények (H02, 9.6).
 */
export function placeRecorded(env: PlanEnv, state: PlanState): void {
  const { linked, ctx, byId } = env
  const { recordedInFlightLogger, recordedIds } = state
  // Amit az oktató már felvitt a FlightLoggerbe (rögzítettnek jelölte, vagy a növendék és a
  // feladat alapján felismerhető), azt a motor nem tervezi újra: a FlightLogger-foglalás foglalja
  // a helyét. A rögzített, de még le nem hozott (vagy hiányzó) igény helye le van zárva.
  for (const l of linked.links) {
    if (!byId.has(l.requestId)) continue
    recordedIds.add(l.requestId)
    recordedInFlightLogger.push({ requestId: l.requestId, bookingId: l.bookingId, slot: l.slot, ...(l.recorded ? {} : { detected: true }), ...(l.moved ? { moved: true } : {}) })
  }
  for (const r of [...linked.pending, ...linked.missing].sort((a, b) => a.requestId.localeCompare(b.requestId))) {
    const request = byId.get(r.requestId)
    if (!request) continue
    recordedIds.add(request.id)
    // A rögzítés óta váltott feladat (időtartam) a lezárt hely hosszát is igazítja.
    const e = ctx.evaluate(request, ctx.timesOfRecorded(request, r.slot), 'forced')!
    commit(env, state, e, 'instructor', false, undefined, { recorded: true })
  }
  // A FlightLogger-jelölt igények (9.7) rendes tervezett tételek: a döntéseik (a javasolt hely,
  // illetve a halasztás) érvényesek, és a motor ugyanúgy tervezi őket; a régi hely nem foglal.
}
