import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { TestProject } from 'vitest/node'
import type { CallLog } from './recorder'

/**
 * A hívásnapló-aranyminta összevetése (refaktor-terv 0.1, `tests/golden/README.md`). A tesztfájlok a
 * motor belépési pontjainak hívásait (bemenet → kimenet lenyomat) egy ideiglenes mappába írják; a
 * futás végén ez a függvény összeveti őket a `tests/golden/manifest.json`-nal.
 *
 * - Eltérő kimenet ugyanarra a bemenetre: mindig hiba (a viselkedés megváltozott).
 * - Egy futáson belül ugyanarra a bemenetre más kimenet: mindig hiba (nem determinisztikus).
 * - Új vagy hiányzó hívás, elavult tesztfájl a manifestben: teljes futásnál hiba, szűrt futásnál
 *   (egy fájl, `-t`) csak jelzés. Felülírás: `GOLDEN_STRICT=1` vagy `GOLDEN_STRICT=0`.
 * - `GOLDEN_UPDATE=1` (`npm run golden:update`): a manifest frissül a futás szerint.
 * - `GOLDEN_DUMP=<mappa>` (`npm run golden:diff`): a kanonikus kimenetek is kiíródnak.
 */

declare module 'vitest' {
  export interface ProvidedContext {
    goldenDir: string
    goldenDump: string
  }
}

interface Manifest {
  readonly comment: string
  readonly files: Record<string, CallLog>
}

const MANIFEST = resolve('tests/golden/manifest.json')
const COMMENT =
  'Hívásnapló-aranyminta (refaktor-terv 0.1, tests/golden/README.md): tesztfájl → belépési pont → bemenet-lenyomat → kimenet-lenyomat. Kézzel ne szerkeszd; frissítés: npm run golden:update.'

/** Teljes futás: `vitest run` fájlszűrő és névszűrő nélkül. */
function isFullRun(): boolean {
  const env = process.env.GOLDEN_STRICT
  if (env === '1') return true
  if (env === '0') return false
  const args = process.argv.slice(2)
  const runAt = args.indexOf('run')
  if (runAt < 0) return false
  const rest = args.slice(runAt + 1)
  if (rest.some((a) => a === '-t' || a.startsWith('--testNamePattern') || a.startsWith('-t='))) return false
  // Kapcsolóérték nélküli pozicionális argumentum = fájlszűrő.
  const valued = new Set(['--reporter', '--project', '--pool', '--maxWorkers', '--minWorkers', '--shard', '--root', '--dir', '--config', '-c', '--environment'])
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!
    if (a.startsWith('-')) {
      if (valued.has(a)) i++
      continue
    }
    return false
  }
  return true
}

function readManifest(): Manifest {
  if (!existsSync(MANIFEST)) return { comment: COMMENT, files: {} }
  return JSON.parse(readFileSync(MANIFEST, 'utf8')) as Manifest
}

function sortedFiles(files: Record<string, CallLog>): Record<string, CallLog> {
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)))
}

export default function setup(project: TestProject): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'flightbooker-golden-'))
  project.provide('goldenDir', dir)
  project.provide('goldenDump', process.env.GOLDEN_DUMP ? resolve(process.env.GOLDEN_DUMP) : '')

  return () => {
    try {
      const runs = readdirSync(dir).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as { file: string; log: CallLog; unstable: string[] })
      const full = isFullRun()
      const update = process.env.GOLDEN_UPDATE === '1'
      const manifest = readManifest()
      const errors: string[] = []
      const notes: string[] = []

      const unstable = runs.flatMap((r) => r.unstable.map((u) => `${r.file}: ${u}`))
      for (const u of unstable) errors.push(`Nem determinisztikus (ugyanarra a bemenetre más kimenet egy futáson belül): ${u}`)

      if (update) {
        if (errors.length > 0) throw new Error(`Az aranyminta nem frissíthető:\n${errors.join('\n')}`)
        const files = full ? {} : { ...manifest.files }
        for (const r of runs) files[r.file] = r.log
        writeFileSync(MANIFEST, `${JSON.stringify({ comment: COMMENT, files: sortedFiles(files) }, null, 1)}\n`)
        const count = Object.values(files).reduce((n, log) => n + Object.values(log).reduce((m, byInput) => m + Object.keys(byInput).length, 0), 0)
        console.log(`\nAranyminta frissítve: ${Object.keys(files).length} tesztfájl, ${count} hívás (${full ? 'teljes' : 'részleges'} futás).`)
        return
      }

      let matched = 0
      const ran = new Set<string>()
      for (const r of runs) {
        ran.add(r.file)
        const known = manifest.files[r.file]
        if (!known) {
          ;(full ? errors : notes).push(`${r.file}: a tesztfájl hívásai nincsenek a manifestben`)
          continue
        }
        for (const [fn, byInput] of Object.entries(r.log)) {
          for (const [input, output] of Object.entries(byInput)) {
            const expected = known[fn]?.[input]
            if (expected === undefined) (full ? errors : notes).push(`${r.file}: új hívás ${fn} ${input}`)
            else if (expected !== output) errors.push(`${r.file}: ELTÉRŐ KIMENET ${fn} ${input} (várt ${expected}, kapott ${output})`)
            else matched++
          }
        }
        for (const [fn, byInput] of Object.entries(known)) {
          for (const input of Object.keys(byInput)) {
            if (r.log[fn]?.[input] === undefined) (full ? errors : notes).push(`${r.file}: hiányzó hívás ${fn} ${input}`)
          }
        }
      }
      if (full) {
        for (const file of Object.keys(manifest.files)) if (!ran.has(file)) errors.push(`${file}: a manifestben van, de nem futott (elavult?)`)
      }

      if (notes.length > 0) console.log(`\nAranyminta: ${notes.length} jelzés (szűrt futás, nem hiba):\n${notes.slice(0, 10).join('\n')}${notes.length > 10 ? '\n…' : ''}`)
      if (errors.length > 0) {
        const mismatch = errors.some((e) => e.includes('ELTÉRŐ KIMENET') || e.startsWith('Nem determinisztikus'))
        throw new Error(
          [
            `Aranyminta: ${errors.length} hiba (${matched} hívás egyezik).`,
            ...errors.slice(0, 25),
            ...(errors.length > 25 ? [`… és még ${errors.length - 25}`] : []),
            '',
            mismatch
              ? 'A motor kimenete megváltozott. Refaktor-lépésben ez nem lehet: keresd meg az okát (npm run golden:diff). Szándékos viselkedés-változásnál (Viselkedés: HJ-xxx): npm run golden:update, és indokold az eltéréseket a commitban.'
              : 'Új, hiányzó vagy elavult tesztfájl-hívások: ha a tesztek szándékosan változtak, futtasd: npm run golden:update.',
          ].join('\n'),
        )
      }
      console.log(`\nAranyminta: ${matched} hívás egyezik (${ran.size} tesztfájl${full ? ', teljes futás' : ''}).`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
