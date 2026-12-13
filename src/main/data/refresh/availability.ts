import { toIso } from '../../../core/time/zoned'
import { FlightLoggerGraphQLError, type FlightLoggerClient } from '../../net/flightLogger/client'
import { AvailabilityBatchQuery, UserAvailabilitiesQuery } from '../../net/flightLogger/queries'
import { slotValues } from '../../net/flightLogger/queries/common'
import { AVAILABILITY_BATCH_SIZE } from '../../net/flightLogger/queries/users'
import type { UserAvailability } from '../../net/flightLogger/types'
import { chunks } from './parts'
import { isRecent, type AvailabilityEvents, type WeekSession } from './session'

const eventsOf = (events: readonly UserAvailability[]): AvailabilityEvents => events.map((e) => ({ start: e.startsAt, end: e.endsAt, unavailable: e.unavailable }))

/**
 * A hét ráérései (ADT-02, SZB-03, HJ-086): tíz személy egy kérésben. Személyenként külön eredmény jön, mert egy hiba csak
 * azt az egy személyt érinti (HJ-076): ha a közös kérést a szerver elutasítja, vagy valakinek sok eseménye van, az
 * érintettek egyenként, lapozva töltődnek le. Korlátnál vagy hálózati hibánál nincs egyenkénti próbálkozás.
 */
export function availabilityLoader(
  client: FlightLoggerClient,
  ids: readonly string[],
  window: { readonly fromMs: number; readonly toMs: number },
  week: WeekSession,
  nowMs: number,
  weekMs: number,
): (id: string) => Promise<AvailabilityEvents> {
  const range = { from: toIso(window.fromMs), to: toIso(window.toMs) }
  const known = (id: string): AvailabilityEvents | undefined => {
    const entry = week.availability.get(id)
    return entry && isRecent(entry.at, nowMs, weekMs) ? entry.value : undefined
  }
  const single = async (id: string): Promise<AvailabilityEvents> => eventsOf(await client.fetchAll(UserAvailabilitiesQuery, { id, ...range }, (d) => d.user?.availabilities))

  /** Egy közös kérés; akinek a ráérése nincs (teljesen) az eredményben, azt egyenként kell kérni. */
  const batch = async (group: readonly string[]): Promise<ReadonlyMap<string, AvailabilityEvents>> => {
    const result = new Map<string, AvailabilityEvents>()
    try {
      const data = await client.query(AvailabilityBatchQuery, { ...range, ...slotValues(AVAILABILITY_BATCH_SIZE, group) })
      group.forEach((id, i) => {
        const list = data[`u${i}`]?.availabilities
        if (list && !list.pageInfo.hasNextPage) result.set(id, eventsOf((list.nodes ?? []).filter((e) => e !== null)))
      })
    } catch (error) {
      if (!(error instanceof FlightLoggerGraphQLError)) throw error
    }
    return result
  }

  const groupOf = new Map<string, Promise<ReadonlyMap<string, AvailabilityEvents>>>()
  // Egy személynél a közös kérés nem takarít meg semmit.
  for (const group of chunks([...new Set(ids)].filter((id) => !known(id)), AVAILABILITY_BATCH_SIZE).filter((g) => g.length > 1)) {
    const result = batch(group)
    for (const id of group) groupOf.set(id, result)
  }
  return async (id) => {
    const recent = known(id)
    if (recent) return recent
    const events = (await groupOf.get(id))?.get(id) ?? (await single(id))
    week.availability.set(id, { at: nowMs, value: events })
    return events
  }
}
