import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { addDays, localParts, localToMs, toIso } from '../src/core/time/zoned'
import { APP_DISPLAY_NAME } from '../src/core/update/appNames'
import { readMacKeychainPassword, readStableApiKey } from '../src/main/dev/stableApiKey'
import { FlightLoggerClient, FlightLoggerGraphQLError } from '../src/main/net/flightLogger/client'
import { UserAvailabilitiesQuery, UserLookupQuery, UsersByRoleQuery, ViewerQuery } from '../src/main/net/flightLogger/queries'
import { askHidden } from './discovery/prompt'
import { availabilityReport, mondayOf } from './lekeres/availability'
import { parseLekeresArgs, USAGE, type Who } from './lekeres/input'
import { probeProgress, progressReport } from './lekeres/progress'

/**
 * Hibakereső lekérdező eszköz: a felhasználó a saját gépén lekérhet egy-egy adatot a FlightLoggerből
 * (egy személy heti ráérése; egy növendék elkönyvelt feladatainak elérhetősége), és a kimenetet
 * kitakarva adhatja tovább. Csak olvas: minden kérés rögzített lekérdezés, az allowedFetch-en és a readOnlyGuardon megy át (ALP-02, ALP-03).
 *
 * Az API-kulcs (ALP-06, a felhasználó döntése: 2026-11-30): a Foglalástervező titoktárolójából, a
 * macOS Kulcskarika engedélyével (ugyanúgy, mint a DEV kulcsátvétele, FRS-11), vagy rejtett
 * bevitellel. Csak a memóriában van; képernyőre, fájlba, naplóba nem kerül.
 *
 * Futtatás: npm run lekeres -- raeres --email valaki@iskola.hu [--het 2026-11-30]
 *           npm run lekeres -- haladas --nev "Kovács"
 */

const DEFAULT_TIMEZONE = 'Europe/Budapest'

function appDataDir(): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support')
  if (process.platform === 'win32') return process.env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming')
  return process.env['XDG_CONFIG_HOME'] ?? join(homedir(), '.config')
}

async function loadApiKey(appName: string, manual: boolean): Promise<string> {
  if (!manual && process.platform === 'darwin') {
    console.log(`A kulcsot a(z) „${appName}” titoktárolójából veszem. A macOS engedélyt kérhet: add meg a Mac jelszavadat, és válaszd az „Engedélyezés” gombot.`)
    try {
      return await readStableApiKey({ stableDir: join(appDataDir(), appName), appName, platform: process.platform, readKeychainPassword: readMacKeychainPassword })
    } catch (error) {
      console.log(`Nem sikerült: ${error instanceof Error ? error.message : 'ismeretlen hiba'}`)
    }
  }
  return askHidden('FlightLogger API-kulcs (nem jelenik meg gépeléskor; Enter: kilépés): ')
}

/** A program beállításának időzónája (a repülőtéré); hiányában a FlightLogger-fiók foglalási időzónája. */
async function settingsTimeZone(appName: string): Promise<string | undefined> {
  try {
    const settings = JSON.parse(await readFile(join(appDataDir(), appName, 'beallitasok.json'), 'utf8')) as { airport?: { timezone?: unknown } }
    return typeof settings.airport?.timezone === 'string' ? settings.airport.timezone : undefined
  } catch {
    return undefined
  }
}

const fold = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()

interface Person {
  readonly id: string
  readonly callSign?: string
  readonly name?: string
}

const personOf = (u: { id: string; callSign: string; firstName: string | null; lastName: string | null }): Person => ({
  id: u.id,
  callSign: u.callSign,
  name: [u.firstName, u.lastName].filter(Boolean).join(' '),
})

/** A megadott személy; több találatnál vagy találat nélkül `undefined` (az okot kiírja). */
async function resolvePerson(client: FlightLoggerClient, who: Who, viewerId: string): Promise<Person | undefined> {
  if (who.kind === 'me') return { id: viewerId, name: 'te (a kulcs tulajdonosa)' }
  if (who.kind === 'id') return { id: who.value }
  let found: Person[]
  if (who.kind === 'name') {
    const needle = fold(who.value)
    const students = await client.fetchAll(UsersByRoleQuery, { roles: ['STUDENT'] }, (d) => d.users)
    found = students.map(personOf).filter((p) => fold(p.name ?? '').includes(needle))
  } else {
    const users = await client.fetchAll(UserLookupQuery, who.kind === 'email' ? { email: who.value } : { callSign: who.value }, (d) => d.users)
    found = users.map(personOf)
  }
  if (found.length === 1) return found[0]
  if (found.length === 0) {
    console.log(`Nincs találat (${who.kind === 'email' ? 'e-mail' : who.kind === 'callSign' ? 'hívójel' : 'név'}: ${who.value}). Az e-mail és a hívójel pontos egyezés; a név a növendékek között keres.`)
    return undefined
  }
  console.log(`Több találat (${found.length}); futtasd újra a megfelelő --id értékkel:`)
  for (const p of found.slice(0, 30)) console.log(`  --id ${p.id}   ${p.name ?? ''}${p.callSign ? ` (${p.callSign})` : ''}`)
  if (found.length > 30) console.log(`  … és még ${found.length - 30}; pontosítsd a nevet.`)
  return undefined
}

async function main(): Promise<void> {
  let options
  try {
    options = parseLekeresArgs(process.argv.slice(2))
  } catch (error) {
    console.log(`${(error as Error).message}\n\n${USAGE}`)
    process.exitCode = 1
    return
  }
  const appName = options.dev ? APP_DISPLAY_NAME.dev : APP_DISPLAY_NAME.stable

  console.log('Foglalástervező – lekérdezés (csak olvas a FlightLoggerből)\n')
  const apiKey = await loadApiKey(appName, options.manualKey)
  if (apiKey === '') {
    console.log('Nincs kulcs, kilépek.')
    process.exitCode = 1
    return
  }
  const client = new FlightLoggerClient({ apiKey })

  const viewer = (await client.query(ViewerQuery, {})).user
  if (!viewer) throw new Error('A FlightLogger nem adta vissza a kulcs tulajdonosát.')
  const timeZone = (await settingsTimeZone(appName)) ?? viewer.bookingTimeZone ?? DEFAULT_TIMEZONE
  const weekStart = mondayOf(options.week ?? localParts(Date.now(), timeZone).date)
  const fromMs = localToMs(weekStart, 0, timeZone)
  const toMs = localToMs(addDays(weekStart, 7), 0, timeZone)

  const person = await resolvePerson(client, options.who, viewer.id)
  if (!person) {
    process.exitCode = 1
    return
  }

  if (options.command === 'haladas') {
    console.log('Végigpróbálom az utakat; a FlightLogger kéréskorlátja miatt ez néhány perc is lehet.')
    const result = await probeProgress(client, { studentId: person.id, viewerId: viewer.id, nowMs: Date.now(), onStep: (label) => console.log(`  … ${label}`) })
    console.log('')
    for (const line of progressReport(result)) console.log(line)
    return
  }

  let userFound = false
  let entries
  try {
    entries = await client.fetchAll(UserAvailabilitiesQuery, { id: person.id, from: toIso(fromMs), to: toIso(toMs) }, (d) => {
      if (d.user) userFound = true
      return d.user?.availabilities
    })
  } catch (error) {
    if (error instanceof FlightLoggerGraphQLError) console.log('Megjegyzés: a ráérés a FlightLoggerben iskolánként külön engedélyezendő funkció; ha ki van kapcsolva, ez a lekérdezés hibát ad.')
    throw error
  }
  if (!userFound) {
    console.log(`Nincs ilyen (vagy a kulccsal nem látható) felhasználó: ${person.id}`)
    process.exitCode = 1
    return
  }

  console.log('')
  console.log(`Személy: FlightLogger-azonosító ${person.id}${person.callSign ? `, hívójel ${person.callSign}` : ''}`)
  if (person.name) console.log(`  (név ellenőrzéshez: ${person.name} – megosztás előtt takard ki)`)
  console.log(`Hét: ${weekStart} – ${addDays(weekStart, 6)} (${timeZone})`)
  console.log('')
  for (const line of availabilityReport({ entries: entries.map((e) => ({ start: e.startsAt, end: e.endsAt, unavailable: e.unavailable })), weekStart, timeZone })) console.log(line)
  console.log('')
  console.log('Megosztás előtt nézd át: a név, az azonosító és a hívójel kitakarható, a hibakereséshez az időpontok kellenek.')
}

main().catch((error: unknown) => {
  console.error(`Hiba: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
