import { describe, expect, it } from 'vitest'
import { availabilityReport, mondayOf } from '../../tools/lekeres/availability'
import { parseLekeresArgs } from '../../tools/lekeres/input'
import { localToMs, toIso } from '../../src/core/time/zoned'

/** A hibakereső lekérdező eszköz (npm run lekeres) tiszta részei. Szintetikus adat. */

const TZ = 'Europe/Budapest'
const at = (date: string, hhmm: string): string => {
  const [h, m] = hhmm.split(':').map(Number) as [number, number]
  return toIso(localToMs(date, h * 60 + m, TZ))
}

describe('a lekérdező eszköz kapcsolói', () => {
  it('e-mail, hívójel, azonosító, név és az oktató; a hét mindkét alakban', () => {
    expect(parseLekeresArgs(['raeres', '--email', 'n1@pelda.hu', '--het', '2026-12-02'])).toEqual({ command: 'raeres', who: { kind: 'email', value: 'n1@pelda.hu' }, week: '2026-12-02', dev: false, manualKey: false })
    expect(parseLekeresArgs(['raeres', '--hivojel=ABC']).who).toEqual({ kind: 'callSign', value: 'ABC' })
    expect(parseLekeresArgs(['--id', '123']).who).toEqual({ kind: 'id', value: '123' })
    expect(parseLekeresArgs(['raeres', '--nev', 'Teszt Elek', '--dev', '--kulcs-kezzel'])).toMatchObject({ who: { kind: 'name', value: 'Teszt Elek' }, dev: true, manualKey: true })
    expect(parseLekeresArgs(['raeres', '--oktato']).who).toEqual({ kind: 'me' })
  })

  it('hibás bemenet: nincs vagy több személy, hiányzó érték, rossz nap, ismeretlen parancs', () => {
    expect(() => parseLekeresArgs(['raeres'])).toThrow(/Pontosan egy/)
    expect(() => parseLekeresArgs(['raeres', '--id', '1', '--oktato'])).toThrow(/Pontosan egy/)
    expect(() => parseLekeresArgs(['raeres', '--email'])).toThrow(/értéket/)
    expect(() => parseLekeresArgs(['raeres', '--id', '1', '--het', '12.02'])).toThrow(/ÉÉÉÉ-HH-NN/)
    expect(() => parseLekeresArgs(['foglalasok', '--id', '1'])).toThrow(/Ismeretlen parancs/)
    expect(() => parseLekeresArgs(['raeres', '--id', '1', '--kulcs', 'x'])).toThrow(/Ismeretlen kapcsoló/)
  })

  it('a hét hétfője bármelyik napjából', () => {
    expect(mondayOf('2026-12-03')).toBe('2026-11-30')
    expect(mondayOf('2026-11-30')).toBe('2026-11-30')
    expect(mondayOf('2026-12-06')).toBe('2026-11-30')
  })
})

describe('a ráérés összefoglalója (a motor szabálya szerint)', () => {
  const weekStart = '2026-11-30'
  const day = (lines: string[], label: string): string => lines.find((l) => l.trim().startsWith(label))!

  it('van „ráér” bejegyzés: minden más ráérésen kívül; a „nem elérhető” kivágja a ráérést', () => {
    const lines = availabilityReport({
      weekStart,
      timeZone: TZ,
      entries: [
        { start: at('2026-12-01', '08:00'), end: at('2026-12-01', '12:00'), unavailable: false },
        // Érintkező ráérés: egy sávnak számít.
        { start: at('2026-12-01', '12:00'), end: at('2026-12-01', '16:00'), unavailable: false },
        { start: at('2026-12-03', '08:00'), end: at('2026-12-03', '16:00'), unavailable: false },
        { start: at('2026-12-03', '10:00'), end: at('2026-12-03', '15:00'), unavailable: true },
      ],
    })
    expect(lines[0]).toBe('Ráérési bejegyzések a FlightLoggerben (4):')
    expect(lines).toContain('  NEM ELÉRHETŐ  csütörtök 12.03. 10:00 – csütörtök 12.03. 15:00')
    expect(lines.some((l) => l.includes('minden más időpont „ráérésen kívül”'))).toBe(true)
    expect(day(lines, 'hétfő 11.30.')).toContain('szabad: nincs (egész nap ráérésen kívül)')
    expect(day(lines, 'kedd 12.01.')).toContain('szabad: 08:00–16:00')
    expect(day(lines, 'csütörtök 12.03.')).toContain('szabad: 08:00–10:00, 15:00–16:00   [nem elérhető: 10:00–15:00]')
  })

  it('nincs „ráér” bejegyzés: csak a „nem elérhető” akadályoz; a napon átnyúló sáv mindkét napon látszik', () => {
    const lines = availabilityReport({
      weekStart,
      timeZone: TZ,
      entries: [{ start: at('2026-12-03', '18:00'), end: at('2026-12-05', '00:00'), unavailable: true }],
    })
    expect(lines.some((l) => l.includes('csak a „nem elérhető” sávok akadályoznak'))).toBe(true)
    expect(day(lines, 'szerda 12.02.')).toContain('szabad: 00:00–24:00')
    expect(day(lines, 'csütörtök 12.03.')).toContain('szabad: 00:00–18:00   [nem elérhető: 18:00–24:00]')
    expect(day(lines, 'péntek 12.04.')).toContain('szabad: nincs (nem elérhető)   [nem elérhető: 00:00–24:00]')
  })

  it('üres lista', () => {
    const lines = availabilityReport({ weekStart, timeZone: TZ, entries: [] })
    expect(lines.slice(0, 2)).toEqual(['Ráérési bejegyzések a FlightLoggerben (0):', '  nincs'])
    expect(day(lines, 'vasárnap 12.06.')).toContain('szabad: 00:00–24:00')
  })
})
