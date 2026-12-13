import { toIso } from '../../../core/time/zoned'
import { FlightLoggerGraphQLError, type FlightLoggerClient } from '../../net/flightLogger/client'
import { ProgressChangesQuery, StudentProgramTrainingsQuery, TrainingsQuery } from '../../net/flightLogger/queries'
import { slotValues } from '../../net/flightLogger/queries/common'
import { hasProgressChange, PROGRESS_BATCH_SIZE } from '../../net/flightLogger/queries/programs'
import type { Connection, ProgressTraining, StudentProgram } from '../../net/flightLogger/types'
import { CATALOG_OVERLAP_MS } from './catalog'
import { isFresh, type HistoryCache } from './history'
import { chunks, uniqueById } from './parts'
import { isRecent } from './session'

/**
 * A növendékek elkönyvelt feladatainak letöltése (ADT-04, HJ-084). A `trainings` lekérdezés az oktatói kulccsal csak a
 * kulcs tulajdonosa által oktatott feladatokat adja; a növendék programjai alatt viszont mindegyik látszik, a más
 * oktatóval repültek is (élő próba: 2026-12-13, `npm run lekeres -- haladas`).
 */

/** Védőkorlát a programok lapozásához; egy növendéknek néhány programja van. */
const MAX_PROGRAMS = 100

/** Egy növendék elkönyvelt feladatai a programjaiból: programonként, azon belül laponként. */
export async function fetchProgramTrainings(client: FlightLoggerClient, studentId: string, changedAfter?: string): Promise<ProgressTraining[]> {
  const result: ProgressTraining[] = []
  let programAfter: string | null = null
  for (let i = 0; i < MAX_PROGRAMS; i++) {
    let program: StudentProgram | undefined
    let pageInfo: Connection<StudentProgram>['pageInfo'] | undefined
    const items = await client.fetchAll(StudentProgramTrainingsQuery, { id: studentId, programAfter, ...(changedAfter ? { changedAfter } : {}) }, (d) => {
      const programs = d.user?.userPrograms
      const current = programs?.nodes?.[0] ?? undefined
      // A következő lap ugyanabból a programból jöjjön: különben hiányos lenne a haladás.
      if (program && current?.id !== program.id) throw new Error('a növendék programjainak sorrendje letöltés közben megváltozott; próbáld újra.')
      program = current
      pageInfo = programs?.pageInfo
      return current?.trainings
    })
    const userProgram = program ? { id: program.id, name: program.name, programRevision: program.programRevision } : null
    result.push(...items.map((t) => ({ ...t, student: { id: studentId }, userProgram })))
    if (!pageInfo?.hasNextPage || !pageInfo.endCursor) return result
    programAfter = pageInfo.endCursor
  }
  throw new Error('a növendék programjainak lapozása nem ért véget.')
}

/**
 * Kinek változott a haladása (HJ-086): egy kérés tíz növendékre, növendékenként egy helyett. Ha a szerver ezt a
 * lekérdezést nem fogadja el, mindenkit változottnak veszünk.
 */
async function changedProgress(client: FlightLoggerClient, studentIds: readonly string[], changedAfter: string): Promise<{ readonly own: boolean; readonly students: readonly string[] }> {
  const results = await Promise.all(
    chunks(studentIds, PROGRESS_BATCH_SIZE).map(async (ids) => {
      try {
        const data = await client.query(ProgressChangesQuery, { userIds: ids, changedAfter, ...slotValues(PROGRESS_BATCH_SIZE, ids) })
        return { own: (data.own.nodes ?? []).length > 0, students: ids.filter((_, i) => hasProgressChange(data[`u${i}`])) }
      } catch (error) {
        if (!(error instanceof FlightLoggerGraphQLError)) throw error
        return { own: true, students: ids }
      }
    }),
  )
  return { own: results.some((r) => r.own), students: results.flatMap((r) => r.students) }
}

/** A megadott növendékek összes elkönyvelt feladata; `changedAfter` esetén csak az azóta módosultak. */
export async function fetchProgress(client: FlightLoggerClient, studentIds: readonly string[], changedAfter?: string): Promise<ProgressTraining[]> {
  if (studentIds.length === 0) return []
  const changed = changedAfter ? await changedProgress(client, studentIds, changedAfter) : { own: true, students: studentIds }
  const [own, ...byStudent] = await Promise.all([
    // A saját feladatok a régi úton is: ami nem tartozik látható programhoz, az se vesszen el.
    changed.own ? client.fetchAll(TrainingsQuery, { userIds: [...studentIds], all: true, ...(changedAfter ? { changedAfter } : {}) }, (d): Connection<ProgressTraining> => d.trainings) : [],
    ...changed.students.map((id) => fetchProgramTrainings(client, id, changedAfter)),
  ])
  return uniqueById([own, ...byStudent])
}

type ProgressEntry = NonNullable<HistoryCache['trainings']>

/**
 * A hozzárendelt növendékek haladása a gyorsítótárral: akié megvan, annál csak a változás, akié nincs (új növendék),
 * annál minden; `sharedMs`-nél frissebb gyorsítótárnál kérés nélkül. A gyorsítótárban csak a hozzárendeltek maradnak:
 * a többiek változásai nem jönnek le, így később elavultak lennének (HJ-086).
 */
export async function loadProgress(client: FlightLoggerClient, cached: HistoryCache['trainings'], assigned: readonly string[], nowMs: number, sharedMs: number): Promise<ProgressEntry> {
  const now = toIso(nowMs)
  const usable = cached?.allInstructors && isFresh(cached, nowMs) ? cached : undefined
  const known = usable ? assigned.filter((id) => usable.userIds.includes(id)) : []
  if (!usable || known.length === 0) return { fullAt: now, fetchedAt: now, items: await fetchProgress(client, assigned), userIds: [...assigned], allInstructors: true }
  const missing = assigned.filter((id) => !known.includes(id))
  const fetchedAt = Date.parse(usable.fetchedAt)
  const recent = isRecent(fetchedAt, nowMs, sharedMs)
  const [changed, added] = await Promise.all([
    recent ? [] : fetchProgress(client, known, toIso(Math.min(fetchedAt, nowMs) - CATALOG_OVERLAP_MS)),
    fetchProgress(client, missing),
  ])
  const ids = new Set(known)
  const kept = usable.items.filter((t) => t.student && ids.has(t.student.id))
  return { fullAt: usable.fullAt, fetchedAt: recent ? usable.fetchedAt : now, items: uniqueById([changed, added, kept]), userIds: [...assigned], allInstructors: true }
}
