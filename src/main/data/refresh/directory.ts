import type { DirectoryClass, DirectoryPerson } from '../../../core/model/dataBundle'
import { toIso } from '../../../core/time/zoned'
import type { FlightLoggerClient } from '../../net/flightLogger/client'
import { UsersByRoleQuery } from '../../net/flightLogger/queries'
import type { Classroom, FleetAircraft, SchoolClass, User } from '../../net/flightLogger/types'
import { mapAircraft } from '../mapping'
import { CATALOG_OVERLAP_MS } from './catalog'
import { uniqueById, type Outcome } from './parts'
import { isRecent } from './session'

/**
 * A névjegyzék (gépek, termek, felhasználók, osztályok) letöltése és összerakása (refaktor-terv 6.2). A névjegyzék
 * felhasználói a főfolyamat memóriájában is megmaradnak, így a következő frissítés csak a változásokat kéri le.
 */

/** Memóriabeli névjegyzék-gyorsítótár: szerepkörönként a felhasználók és a letöltés ideje. */
export interface UserDirectoryCache {
  value?: {
    /** Az utolsó (teljes vagy változás szerinti) letöltés ideje. */
    readonly fetchedAt: number
    /** Az utolsó teljes letöltés ideje. */
    readonly fullAt?: number
    readonly byRole: Readonly<Record<'STUDENT' | 'FLIGHT_INSTRUCTOR', readonly User[]>>
  }
}

/** Ennyi idő után a névjegyzéket újra teljesen letöltjük (a törölt felhasználók miatt). */
const USER_FULL_REFRESH_MS = 12 * 60 * 60 * 1000
/** Felhasználónként négy mező: a nagy lap belefér az összetettségi korlátba (HJ-086). */
const USERS_PAGE_SIZE = 500

/** Használható-e a memóriabeli névjegyzék: 12 óránként a törölt felhasználók miatt teljes letöltés kell. */
const usersUsable = (cache: UserDirectoryCache['value'], nowMs: number): boolean => cache !== undefined && cache.fetchedAt <= nowMs && nowMs - (cache.fullAt ?? cache.fetchedAt) < USER_FULL_REFRESH_MS

/**
 * Egy szerepkör felhasználóinak letöltése. A memóriabeli névjegyzéket a létrehozáskor olvassa: friss példánynál
 * csak az azóta változott felhasználók jönnek le, `listsMs`-nél frissebbnél kérés sem megy.
 */
export function usersOfRole(client: FlightLoggerClient, userCache: UserDirectoryCache | undefined, nowMs: number, listsMs = 0): (role: 'STUDENT' | 'FLIGHT_INSTRUCTOR') => Promise<User[]> {
  const cachedUsers = userCache?.value
  const usersOf = async (role: 'STUDENT' | 'FLIGHT_INSTRUCTOR'): Promise<User[]> => {
    if (!cachedUsers || !usersUsable(cachedUsers, nowMs)) return client.fetchAll(UsersByRoleQuery, { roles: [role] }, (d) => d.users, { pageSize: USERS_PAGE_SIZE })
    if (isRecent(cachedUsers.fetchedAt, nowMs, listsMs)) return [...cachedUsers.byRole[role]]
    const changed = await client.fetchAll(UsersByRoleQuery, { roles: [role], changedAfter: toIso(cachedUsers.fetchedAt - CATALOG_OVERLAP_MS) }, (d) => d.users, { pageSize: USERS_PAGE_SIZE })
    return uniqueById([changed, cachedUsers.byRole[role]])
  }
  return usersOf
}

/**
 * A névjegyzék részeinek eredménye. A gépek már sikeresek: a hibájuk végzetes, és a `refreshLive` közvetlenül a
 * bevárásuk után dönt róla.
 */
export interface DirectoryOutcomes {
  readonly aircraft: readonly FleetAircraft[]
  readonly rooms: Outcome<readonly Classroom[]>
  readonly students: Outcome<User[]>
  readonly instructors: Outcome<User[]>
  readonly classes: Outcome<readonly SchoolClass[]>
}

export interface Directory {
  readonly fleet: ReturnType<typeof mapAircraft>[]
  readonly classroomIds: string[]
  readonly classroomNames: Record<string, string>
  readonly people: Record<string, DirectoryPerson>
  readonly classes: Record<string, DirectoryClass>
}

/**
 * A névjegyzék összerakása a részek eredményéből, a régi sorrendben: termek, növendékek és oktatók (ha mindkettő
 * lejött, a memóriabeli névjegyzék frissül), osztályok; a hibák ebben a sorrendben kerülnek az `errors`-ba.
 * Szinkron: a részeket a `refreshLive` várja be, ugyanabban a sorrendben, mint korábban. Egy köztes `async` függvény
 * a hibás frissítésnél eltolná, hány rész van kész, amikor a frissítés megszakad (a frissítési háló ezt rögzíti).
 */
export function assembleDirectory(outcomes: DirectoryOutcomes, userCache: UserDirectoryCache | undefined, nowMs: number, errors: string[], listsMs = 0): Directory {
  const fleet = outcomes.aircraft.map(mapAircraft)

  let classroomIds: string[] = []
  const classroomNames: Record<string, string> = {}
  const rooms = outcomes.rooms
  if (rooms.ok) {
    classroomIds = rooms.value.map((r) => r.id)
    for (const r of rooms.value) classroomNames[r.id] = r.name
  } else errors.push(rooms.error)

  const studentsOutcome = outcomes.students
  const instructorsOutcome = outcomes.instructors
  if (userCache && studentsOutcome.ok && instructorsOutcome.ok) {
    const previous = userCache.value
    const usable = previous !== undefined && usersUsable(previous, nowMs)
    // A kérés nélkül felhasznált névjegyzék ideje a régi marad.
    if (!usable || !isRecent(previous.fetchedAt, nowMs, listsMs)) {
      const fullAt = usable ? (previous.fullAt ?? previous.fetchedAt) : nowMs
      userCache.value = { fetchedAt: nowMs, fullAt, byRole: { STUDENT: studentsOutcome.value, FLIGHT_INSTRUCTOR: instructorsOutcome.value } }
    }
  }
  const people: Record<string, DirectoryPerson> = {}
  for (const [role, outcome] of [
    ['student', studentsOutcome],
    ['instructor', instructorsOutcome],
  ] as const) {
    if (!outcome.ok) {
      errors.push(outcome.error)
      continue
    }
    for (const u of outcome.value) {
      const name = [u.firstName, u.lastName].filter(Boolean).join(' ') || u.callSign
      if (!people[u.id] || role === 'instructor') people[u.id] = { name, role, ...(u.callSign ? { callSign: u.callSign } : {}) }
    }
  }

  // Osztályok az elmélethez: tagjaik egyenként adhatók hozzá (TRV-01).
  const classes: Record<string, DirectoryClass> = {}
  const classesOutcome = outcomes.classes
  if (classesOutcome.ok) {
    for (const c of classesOutcome.value) classes[c.id] = { name: c.name, memberIds: c.users.filter((u): u is { id: string } => u !== null).map((u) => u.id) }
  } else errors.push(classesOutcome.error)

  return { fleet, classroomIds, classroomNames, people, classes }
}
