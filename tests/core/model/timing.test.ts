import { describe, expect, it } from 'vitest'
import { outsidePreferredWindows, type RequestTiming } from '@core/model/planning'

/** HJ-064: a „Miért ide?” panel jelzi, ha az igény a megadott (nem kizárólagos) időablakon kívülre került. */
describe('outsidePreferredWindows (TRV-02, HJ-064)', () => {
  const windows = [
    { start: '2026-12-07T09:00:00.000Z', end: '2026-12-07T12:00:00.000Z' },
    { start: '2026-12-08T09:00:00.000Z', end: '2026-12-08T12:00:00.000Z' },
  ]
  const preferred: RequestTiming = { kind: 'preferred', windows }
  const at = (iso: string): number => Date.parse(iso)

  it('az ablakon kívüli kezdés kívül esik', () => {
    expect(outsidePreferredWindows(preferred, at('2026-12-07T07:00:00.000Z'))).toBe(true)
    expect(outsidePreferredWindows(preferred, at('2026-12-09T10:00:00.000Z'))).toBe(true)
  })

  it('az ablak határán és belsejében kezdődő elhelyezés nem esik kívül', () => {
    expect(outsidePreferredWindows(preferred, at('2026-12-07T09:00:00.000Z'))).toBe(false)
    expect(outsidePreferredWindows(preferred, at('2026-12-08T12:00:00.000Z'))).toBe(false)
    expect(outsidePreferredWindows(preferred, at('2026-12-08T10:30:00.000Z'))).toBe(false)
  })

  it('fix időpontnál, ablak nélkül és kizárólagos ablaknál nincs mit jelezni', () => {
    expect(outsidePreferredWindows(undefined, at('2026-12-07T07:00:00.000Z'))).toBe(false)
    expect(outsidePreferredWindows({ kind: 'fixed', start: '2026-12-07T07:00:00.000Z' }, at('2026-12-09T07:00:00.000Z'))).toBe(false)
    expect(outsidePreferredWindows({ kind: 'preferred', windows: [] }, at('2026-12-07T07:00:00.000Z'))).toBe(false)
    // A kizárólagos ablakon kívüli hely kizáró feltétel (`timeWindow`), azt a figyelmeztetés mondja meg.
    expect(outsidePreferredWindows({ kind: 'preferred', windows, onlyWithin: true }, at('2026-12-07T07:00:00.000Z'))).toBe(false)
  })
})
