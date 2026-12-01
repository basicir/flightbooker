import { mkdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterAll, expect, inject, vi } from 'vitest'
import { digest } from './canonical'
import { setDump, takeLog } from './recorder'

/**
 * Hívásnapló-aranyminta (refaktor-terv 0.1, `tests/golden/README.md`). Minden tesztfájl előtt lefut:
 * a motor nyilvános belépési pontjait burokba teszi, a fájl végén pedig a hívások lenyomatát
 * kiírja a `globalSetup` által adott mappába. Az összevetés a `tests/golden/globalSetup.ts`-ben van.
 *
 * Csak a stabil, nyilvános belépési pontok kerülnek ide (a felület ezeket hívja). A belső
 * modulok (`context`, `bookingLink`, `teams`, `scoring` …) a refaktor során átalakulhatnak, ezért
 * közvetlenül nem; a viselkedésük a belépési pontok kimenetében látszik.
 */

vi.mock('../../src/core/engine/plan', async (original) => (await import('./recorder')).wrapModule('engine/plan', await original(), { only: ['plan'] }))
vi.mock('../../src/core/engine/autoResolve', async (original) =>
  (await import('./recorder')).wrapModule('engine/autoResolve', await original(), { only: ['autoResolveDecisions'] }),
)
vi.mock('../../src/core/engine/trial', async (original) =>
  (await import('./recorder')).wrapModule('engine/trial', await original(), { only: ['trialPlan', 'withRequests', 'withoutDeferral'] }),
)
vi.mock('../../src/core/engine/openings', async (original) =>
  (await import('./recorder')).wrapModule('engine/openings', await original(), { only: ['findOpenings', 'watchWithCapacity', 'watchCapacity'] }),
)
vi.mock('../../src/core/engine/weekWatch', async (original) => (await import('./recorder')).wrapModule('engine/weekWatch', await original(), { only: ['watchWeek'] }))
vi.mock('../../src/core/draft/weekPlan', async (original) => (await import('./recorder')).wrapModule('draft/weekPlan', await original(), { skip: ['newRequestId'] }))
vi.mock('../../src/core/flImport/importBookings', async (original) => (await import('./recorder')).wrapModule('flImport/importBookings', await original()))
vi.mock('../../src/core/limits/evaluate', async (original) => (await import('./recorder')).wrapModule('limits/evaluate', await original(), { only: ['checkLimitsWith'] }))

const dir = inject('goldenDir')
const dump = inject('goldenDump')
const testPath = expect.getState().testPath
const file = testPath ? relative(process.cwd(), testPath).split('\\').join('/') : undefined

if (dump && file) {
  const fileDir = join(dump, file.replace(/[\\/]/g, '__'))
  mkdirSync(fileDir, { recursive: true })
  setDump(fileDir, (key, text) => writeFileSync(join(fileDir, `${key.replace(/\//g, '_')}.json`), text))
}

afterAll(() => {
  if (!dir || !file) return
  const { log, unstable } = takeLog()
  if (Object.keys(log).length === 0 && unstable.length === 0) return
  writeFileSync(join(dir, `${digest(file)}.json`), JSON.stringify({ file, log, unstable }))
})
