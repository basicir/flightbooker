import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createHistoryCacheStore } from '../../src/main/dataCache'

describe('az előzmény-gyorsítótár lemezen (HJ-085)', () => {
  // HJ-085: a séma nem ismeri a korábbi foglalások `userIds` mezőjét, ezért a betöltés eldobja.
  it.fails('a korábbi foglalások szűrésének felhasználói (userIds) a visszaolvasás után is megvannak', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fb-elozmeny-'))
    try {
      const plain = { encrypt: (text: string) => Buffer.from(text, 'utf8'), decrypt: (data: Buffer) => data.toString('utf8') }
      const store = createHistoryCacheStore(join(dir, 'e.bin'), plain)
      const at = '2026-11-11T10:00:00.000Z'
      await store.save({ pastBookings: { fullAt: at, fetchedAt: at, from: at, to: at, userIds: ['u1'], items: [] } })
      expect((await store.load())?.pastBookings?.userIds).toEqual(['u1'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
