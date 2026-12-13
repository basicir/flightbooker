/** A lekérdező eszköz kapcsolói (tesztelhető, mellékhatás nélkül). */

export type Who =
  | { readonly kind: 'email'; readonly value: string }
  | { readonly kind: 'callSign'; readonly value: string }
  | { readonly kind: 'id'; readonly value: string }
  | { readonly kind: 'name'; readonly value: string }
  | { readonly kind: 'me' }

export interface LekeresOptions {
  readonly command: 'raeres' | 'haladas'
  readonly who: Who
  /** A hét bármelyik napja (ÉÉÉÉ-HH-NN); hiányzik: a mostani hét. */
  readonly week?: string
  /** A Foglalástervező DEV kulcsa a fő változaté helyett. */
  readonly dev: boolean
  /** A kulcsot kézzel, rejtett bevitellel kéri (a titoktároló helyett). */
  readonly manualKey: boolean
}

export const USAGE = [
  'Használat:',
  '  npm run lekeres -- raeres --email valaki@iskola.hu [--het 2026-11-30]',
  '  npm run lekeres -- raeres --hivojel ABC [--het 2026-11-30]',
  '  npm run lekeres -- raeres --id 123456 [--het 2026-11-30]',
  '  npm run lekeres -- raeres --nev "Kovács" [--het 2026-11-30]   (növendékek között keres)',
  '  npm run lekeres -- raeres --oktato [--het 2026-11-30]          (a kulcs tulajdonosa, vagyis te)',
  '  npm run lekeres -- haladas --nev "Kovács"                      (melyik úton látszanak a más oktatóval repült feladatok;',
  '                                                                 --email, --hivojel, --id is jó; csak darabszámot ír ki)',
  'További kapcsolók: --dev (a Foglalástervező DEV kulcsa), --kulcs-kezzel (a kulcsot beírod).',
  'A --het (csak a raeres parancsnál) a hét bármelyik napja lehet; nélküle a mostani hét.',
].join('\n')

const VALUE_FLAGS: Readonly<Record<string, Who['kind'] | 'week'>> = { email: 'email', hivojel: 'callSign', id: 'id', nev: 'name', het: 'week' }

export function parseLekeresArgs(argv: readonly string[]): LekeresOptions {
  const args = [...argv]
  const command = args[0] !== undefined && !args[0].startsWith('--') ? args.shift()! : 'raeres'
  if (command !== 'raeres' && command !== 'haladas') throw new Error(`Ismeretlen parancs: ${command}. Jelenleg ezek vannak: raeres, haladas.`)
  const whos: Who[] = []
  let week: string | undefined
  let dev = false
  let manualKey = false
  while (args.length > 0) {
    const arg = args.shift()!
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg)
    if (!match) throw new Error(`Ismeretlen argumentum: ${arg}`)
    const name = match[1]!
    if (name === 'oktato') whos.push({ kind: 'me' })
    else if (name === 'dev') dev = true
    else if (name === 'kulcs-kezzel') manualKey = true
    else if (name in VALUE_FLAGS) {
      const value = (match[2] ?? args.shift() ?? '').trim()
      if (value === '' || value.startsWith('--')) throw new Error(`A --${name} után add meg az értéket.`)
      const kind = VALUE_FLAGS[name]!
      if (kind === 'week') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T12:00:00Z`))) throw new Error('A --het ÉÉÉÉ-HH-NN alakú nap, például 2026-11-30.')
        week = value
      } else whos.push({ kind, value } as Who)
    } else throw new Error(`Ismeretlen kapcsoló: --${name}`)
  }
  if (whos.length !== 1) throw new Error('Pontosan egy személyt adj meg: --email, --hivojel, --id, --nev vagy --oktato.')
  if (command === 'haladas') {
    if (week !== undefined) throw new Error('A haladas parancsnál nincs --het: a növendék összes feladatát nézi.')
    if (whos[0]!.kind === 'me') throw new Error('A haladas parancs egy növendéket vár: --email, --hivojel, --id vagy --nev.')
  }
  return { command, who: whos[0]!, ...(week ? { week } : {}), dev, manualKey }
}
