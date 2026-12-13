import type { FlightLoggerClient } from '../../net/flightLogger/client'
import { StudentProgramTrainingsQuery, TrainingsQuery } from '../../net/flightLogger/queries'
import type { Connection, ProgressTraining, StudentProgram } from '../../net/flightLogger/types'
import { uniqueById } from './parts'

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

/** A megadott növendékek összes elkönyvelt feladata; `changedAfter` esetén csak az azóta módosultak. */
export async function fetchProgress(client: FlightLoggerClient, studentIds: readonly string[], changedAfter?: string): Promise<ProgressTraining[]> {
  const [own, ...byStudent] = await Promise.all([
    // A saját feladatok a régi úton is: ami nem tartozik látható programhoz, az se vesszen el.
    client.fetchAll(TrainingsQuery, { userIds: [...studentIds], all: true, ...(changedAfter ? { changedAfter } : {}) }, (d): Connection<ProgressTraining> => d.trainings),
    ...studentIds.map((id) => fetchProgramTrainings(client, id, changedAfter)),
  ])
  return uniqueById([own, ...byStudent])
}
