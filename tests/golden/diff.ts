import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * Az aranyminta eltéréseinek olvasható megjelenítése (refaktor-terv 0.1, `tests/golden/README.md`).
 *
 *   npm run golden:diff                 a munkafa összevetése a HEAD-del
 *   npm run golden:diff -- <commit>     a munkafa összevetése egy korábbi committal
 *   npm run golden:diff -- <commit> <tesztfájl …>   csak a megadott tesztfájlok
 *
 * Mindkét változaton lefuttatja a teszteket `GOLDEN_DUMP`-pal (a régit egy ideiglenes git-munkafában),
 * és a hívásonként eltérő kimeneteket mezőnként kiírja: `útvonal: régi → új`. Csak szintetikus
 * tesztadat fut, személyes adat nem jelenhet meg.
 */

const root = resolve('.')
const args = process.argv.slice(2)
const rev = args[0] && !args[0].startsWith('tests/') ? args[0] : 'HEAD'
const files = args.filter((a) => a.startsWith('tests/'))
const work = mkdtempSync(join(tmpdir(), 'flightbooker-golden-diff-'))

function runDump(cwd: string, out: string): void {
  try {
    execFileSync('npx', ['vitest', 'run', ...files], {
      cwd,
      env: { ...process.env, GOLDEN_DUMP: out, GOLDEN_STRICT: '0', GOLDEN_UPDATE: '' },
      stdio: 'ignore',
    })
  } catch {
    // Eltérésnél a teszt (vagy az aranyminta) elbukik; a kiírt kimenetek ettől még megvannak.
  }
}

function readDump(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  if (!existsSync(dir)) return out
  for (const fileDir of readdirSync(dir)) {
    for (const f of readdirSync(join(dir, fileDir))) out.set(`${fileDir.replace(/__/g, '/')} :: ${f.replace(/\.json$/, '')}`, readFileSync(join(dir, fileDir, f), 'utf8'))
  }
  return out
}

/** Tömbelemek kulcsa: igény- vagy dilemma-azonosító, ha minden elemnek egyedi van. */
function keyed(list: unknown[]): Map<string, unknown> | undefined {
  const keyOf = (x: unknown): string | undefined => {
    if (!x || typeof x !== 'object') return undefined
    const o = x as Record<string, unknown>
    const k = o.id ?? o.requestId ?? o.teamId
    return typeof k === 'string' ? `${k}${o.standby === true ? '~standby' : ''}` : undefined
  }
  const keys = list.map(keyOf)
  if (keys.some((k) => k === undefined) || new Set(keys).size !== keys.length) return undefined
  return new Map(list.map((x, i) => [keys[i]!, x]))
}

const short = (v: unknown): string => {
  const s = JSON.stringify(v)
  return s === undefined ? '∅' : s.length > 160 ? `${s.slice(0, 157)}…` : s
}

function diff(a: unknown, b: unknown, path: string, out: string[]): void {
  if (out.length > 60) return
  if (JSON.stringify(a) === JSON.stringify(b)) return
  if (Array.isArray(a) && Array.isArray(b)) {
    const ka = keyed(a)
    const kb = keyed(b)
    if (ka && kb) {
      const orderA = [...ka.keys()].filter((k) => kb.has(k))
      const orderB = [...kb.keys()].filter((k) => ka.has(k))
      if (orderA.join('|') !== orderB.join('|')) out.push(`${path}: sorrend ${short(orderA)} → ${short(orderB)}`)
      for (const k of new Set([...ka.keys(), ...kb.keys()])) diff(ka.get(k), kb.get(k), `${path}[${k}]`, out)
      return
    }
    for (let i = 0; i < Math.max(a.length, b.length); i++) diff(a[i], b[i], `${path}[${i}]`, out)
    return
  }
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const oa = a as Record<string, unknown>
    const ob = b as Record<string, unknown>
    for (const k of new Set([...Object.keys(oa), ...Object.keys(ob)])) diff(oa[k], ob[k], `${path}.${k}`, out)
    return
  }
  out.push(`${path}: ${short(a)} → ${short(b)}`)
}

try {
  const before = join(work, 'regi')
  const after = join(work, 'uj')
  const tree = join(work, 'fa')
  console.log(`Régi változat: ${rev} (ideiglenes munkafa), új: a munkafa. Tesztek futnak…`)
  execFileSync('git', ['worktree', 'add', '--detach', tree, rev], { cwd: root, stdio: 'ignore' })
  symlinkSync(join(root, 'node_modules'), join(tree, 'node_modules'), 'dir')
  runDump(tree, before)
  runDump(root, after)
  const a = readDump(before)
  const b = readDump(after)
  let changed = 0
  for (const key of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const x = a.get(key)
    const y = b.get(key)
    if (x === y) continue
    if (x === undefined || y === undefined) {
      console.log(`\n${key}: ${x === undefined ? 'csak az újban' : 'csak a régiben'} van`)
      continue
    }
    changed++
    const lines: string[] = []
    const parse = (t: string): unknown => (t.startsWith('!throw:') ? { hiba: t.slice(7) } : JSON.parse(t))
    diff(parse(x), parse(y), '', lines)
    console.log(`\n${key}`)
    for (const l of lines) console.log(`  ${l}`)
  }
  console.log(`\n${changed} hívás kimenete tér el (${b.size} összevetve).`)
} finally {
  try {
    execFileSync('git', ['worktree', 'remove', '--force', join(work, 'fa')], { cwd: root, stdio: 'ignore' })
  } catch {
    // már nincs
  }
  rmSync(work, { recursive: true, force: true })
}
