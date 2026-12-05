import type { Snapshot } from './snapshot'

/**
 * A ráérés hiányának jelzése (SZB-03, A6): a motor a ráérés nélküli személyt szabadnak veszi. A le nem jött ráérés
 * (HJ-076, `availabilityFailed`) nem azonos a meg nem adottal: ott a teendő az újbóli frissítés, nem a növendék
 * megkérdezése. `undefined`, ha van ráérés.
 */
export function missingAvailabilityNote(snapshot: Pick<Snapshot, 'availabilities' | 'availabilityFailed'>, userId: string): string | undefined {
  if (snapshot.availabilityFailed?.includes(userId)) return 'A ráérése nem jött le a FlightLoggerből, ezért a motor szabadnak veszi: frissítsd újra az adatokat.'
  if ((snapshot.availabilities[userId] ?? []).length === 0) return 'Nincs megadva ráérés a hétre: a motor szabadnak veszi.'
  return undefined
}
