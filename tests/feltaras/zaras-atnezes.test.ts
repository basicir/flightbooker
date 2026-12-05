/**
 * Hibafeltárás – a refaktor-terv 7.0 lépése: a `refaktor-alap..dev` kódátnézésének leletei.
 *
 * Minden `it.fails` egy megerősített hibát mutat, és a helyes viselkedést várja el – javítás után `it`-re váltva zöld
 * lesz. Az előfeltételt külön, rendes `it` ellenőrzi. A leletek a `docs/hibajegyzek.md`-ben vannak (HJ-078 …). Csak
 * szintetikus adat.
 */
import { describe, expect, it } from 'vitest'
import { createWeekPlan, type WeekPlan } from '../../src/core/draft/weekPlan'
import { createPlanStore, type PlanFileSystem } from '../../src/main/planStoreCore'

/** Memóriabeli fájlrendszer, amelyben a következő írás addig tart, amíg a teszt el nem engedi (lassú lemez). */
function slowWriteFs() {
  const files = new Map<string, string>()
  let hold: Promise<void> | undefined
  const fs: PlanFileSystem = {
    readText: async (p) => files.get(p),
    writeText: async (p, t) => {
      if (hold) await hold
      files.set(p, t)
    },
    rename: async (a, b) => {
      files.set(b, files.get(a)!)
      files.delete(a)
    },
  }
  const holdNextWrite = (): (() => void) => {
    let release!: () => void
    hold = new Promise<void>((r) => (release = r))
    return () => {
      hold = undefined
      release()
    }
  }
  return { fs, holdNextWrite }
}

const WEEK = '2026-11-16'
const older = createWeekPlan(WEEK, '2026-11-15T10:00:00.000Z')
const newer: WeekPlan = { ...older, updatedAt: '2026-11-15T10:05:00.000Z' }

describe('a tervezet mentése és betöltése ugyanarra a hétre (HJ-079)', () => {
  it('előfeltétel: a megvárt mentés után a betöltés az újat adja', async () => {
    const { fs } = slowWriteFs()
    const store = createPlanStore(fs, '/adat/tervek')
    await store.save(older)
    await store.save(newer)
    await expect(store.load(WEEK)).resolves.toEqual(newer)
  })

  it.fails('HJ-079: a még íródó mentés után indított betöltés is az újat adja (gyors A → B → A hétváltás)', async () => {
    const { fs, holdNextWrite } = slowWriteFs()
    const store = createPlanStore(fs, '/adat/tervek')
    await store.save(older)
    // A hétváltáskor kiírt függő mentés (a felület nem várja meg), és közben a visszaváltás betöltése.
    const release = holdNextWrite()
    const saving = store.save(newer)
    const loading = store.load(WEEK)
    release()
    await saving
    await expect(loading).resolves.toEqual(newer)
  })
})
