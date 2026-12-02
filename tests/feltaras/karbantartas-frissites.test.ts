import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { autoAcceptPlan } from '../../src/core/maintenanceSheet/autoAccept'
import { readSheetImage } from '../../src/main/maintenanceSheet/readSheet'

/**
 * Feltárás – H terület: a karbantartási táblázat fotójának beolvasása és automatikus mentése (ERF-04, SZB-06),
 * valamint a program frissítése (FRS-01–FRS-11).
 *
 * A refaktor 1. fázisának bizonyító tesztjei: minden `it.fails` egy megerősített hibát mutat, és a helyes
 * viselkedést várja el (javítás után `it`-re vált). A hibák leírása a `docs/hibajegyzek.md`-ben van (HJ-H…).
 *
 * Csak szintetikus adat: a `tests/fixtures/maintenanceSheet/synthetic-sheet.jpg` kitalált lajstromokkal és
 * óraszámokkal; az OCR helyben fut (tesseract.js, a programmal szállított modell), hálózat nélkül.
 */

const PATHS = { langPath: resolve('node_modules/@tesseract.js-data/eng/4.0.0_best_int') }
const image = new Uint8Array(readFileSync(resolve('tests/fixtures/maintenanceSheet/synthetic-sheet.jpg')))
/** A szintetikus táblázat dátuma; a magától mentés „mai” napjának ezt adjuk (a dátum így biztosan átvehető). */
const SHEET_DATE = '2026-11-09'
const fleet = (...callSigns: string[]) => callSigns.map((callSign) => ({ id: `id-${callSign}`, callSign }))

/**
 * A képen a flotta gépei (HA-DPA, HA-DPB, HA-DCA, HA-DCB) mellett flottán kívüli gépek is szerepelnek (HA-DQA …
 * HA-DQE; a HA-DQE: 3388 → 3401, hátralévő 13 óra). A flottában van egy-egy olyan gép is, amely a képen nincs
 * (például egy másik karbantartónál van, vagy a fotóról lemaradt), és a lajstroma egy betűben tér el a HA-DQE-től.
 */
const GENUINE = ['id-HA-DPA', 'id-HA-DPB', 'id-HA-DCA', 'id-HA-DCB']

describe('H – karbantartási táblázat: lajstrom-illesztés és magától mentés (ERF-04)', () => {
  it('előfeltétel: a flotta képen szereplő gépei helyesen, magától menthetően olvasódnak, a HA-DQE sora „egyezik”', async () => {
    const reading = await readSheetImage(image, fleet('HA-DPA', 'HA-DPB', 'HA-DCA', 'HA-DCB', 'HA-DPE'), PATHS)
    expect(reading.date).toBe(SHEET_DATE)
    const plan = autoAcceptPlan(reading, {}, SHEET_DATE)
    expect(plan.accept.map((r) => r.aircraftId)).toEqual(expect.arrayContaining(GENUINE))
    const dqe = reading.rows.find((r) => r.registration.replace(/\s+/g, '') === 'HA-DQE')
    expect(dqe).toMatchObject({ hours: 13, status: 'ok' })
  }, 120_000)

  it.fails('HJ-006: a flottán kívüli HA-DQE 13 óráját nem adja a képen nem szereplő HA-DPE gépnek, és nem menti magától', async () => {
    // A második (szűkített jelkészletű) olvasásban a flotta jelei között nincs Q, ezért az OCR „HA-DE”-t ad; ez
    // egy kimaradt jellel a HA-DPE-re illik, és mivel az első olvasat nem talált gépet, ütközésellenőrzés sincs.
    const reading = await readSheetImage(image, fleet('HA-DPA', 'HA-DPB', 'HA-DCA', 'HA-DCB', 'HA-DPE'), PATHS)
    const plan = autoAcceptPlan(reading, {}, SHEET_DATE)
    expect(plan.accept.map((r) => r.aircraftId)).not.toContain('id-HA-DPE')
    expect(reading.rows.find((r) => r.aircraftId === 'id-HA-DPE')?.status).not.toBe('ok')
  }, 120_000)

  it.fails('HJ-007: a hibátlanul olvasott HA-DQE-t nem rendeli a képen nem szereplő HA-DOE géphez (Q–O „hasonló jel”), és nem menti magától', async () => {
    const reading = await readSheetImage(image, fleet('HA-DPA', 'HA-DPB', 'HA-DCA', 'HA-DCB', 'HA-DOE'), PATHS)
    const plan = autoAcceptPlan(reading, {}, SHEET_DATE)
    expect(plan.accept.map((r) => r.aircraftId)).not.toContain('id-HA-DOE')
    expect(reading.rows.find((r) => r.aircraftId === 'id-HA-DOE')?.status).not.toBe('ok')
  }, 120_000)
})
