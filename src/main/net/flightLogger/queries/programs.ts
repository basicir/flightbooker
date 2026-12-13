import { defineQuery } from '../defineQuery'
import type { Connection, Program, StudentProgram, Training, TrainingStatus, UserProgram, UserProgramStatus } from '../types'
import { PAGE_INFO, slots, slotVariables, type PageVariables } from './common'

/** ADT-04: programok fázisokkal és feladatokkal (a Lecture adja a tervezett perceket). */
export const ProgramsQuery = defineQuery<{ programs: Connection<Program> }, PageVariables>(
  'Programs',
  /* GraphQL */ `
    query Programs($first: Int, $after: String) {
      programs(first: $first, after: $after) {
        ${PAGE_INFO}
        nodes {
          id
          name
          programType
          aircraftType
          programRevisions(first: 3) {
            ${PAGE_INFO}
            nodes {
              id
              name
              programPhases {
                id
                name
                lectures {
                  id
                  name
                  lessonCategory
                  briefingMinutes
                  debriefingMinutes
                  vfrDualMinutes
                  vfrSoloMinutes
                  vfrSimMinutes
                  vfrSpicMinutes
                  ifrDualMinutes
                  ifrSimMinutes
                  ifrSpicMinutes
                  nightMinutes
                }
              }
            }
          }
        }
      }
    }
  `,
)

/** ADT-04: a növendékek programhoz rendelése. */
export const UserProgramsQuery = defineQuery<
  { userPrograms: Connection<UserProgram> | null },
  PageVariables & { userIds?: string[]; status?: UserProgramStatus[]; all?: boolean; changedAfter?: string }
>(
  'UserPrograms',
  /* GraphQL */ `
    query UserPrograms(
      $userIds: [Id!]
      $status: [UserProgramEnum!]
      $all: Boolean
      $changedAfter: DateTime
      $first: Int
      $after: String
    ) {
      userPrograms(userIds: $userIds, status: $status, all: $all, changedAfter: $changedAfter, first: $first, after: $after) {
        ${PAGE_INFO}
        nodes {
          id
          name
          status
          assignmentDate
          user { id }
          program { id }
          programRevision { id }
        }
      }
    }
  `,
)

/** ADT-04, TRV-19: elkönyvelt feladatok (Training) és a hozzájuk tartozó repülések. */
export const TrainingsQuery = defineQuery<
  { trainings: Connection<Training> },
  PageVariables & {
    userIds?: string[]
    from?: string
    to?: string
    all?: boolean
    status?: TrainingStatus[]
    changedAfter?: string
  }
>(
  'Trainings',
  /* GraphQL */ `
    query Trainings(
      $userIds: [Id!]
      $from: DateTime
      $to: DateTime
      $all: Boolean
      $status: [TrainingStatusEnum!]
      $changedAfter: DateTime
      $first: Int
      $after: String
    ) {
      trainings(
        userIds: $userIds
        from: $from
        to: $to
        all: $all
        status: $status
        changedAfter: $changedAfter
        first: $first
        after: $after
      ) {
        ${PAGE_INFO}
        nodes {
          id
          name
          status
          failedPerformance
          totalSeconds
          briefingSeconds
          debriefingSeconds
          student { id }
          instructor { id }
          lecture {
            id
            name
            lessonCategory
            briefingMinutes
            debriefingMinutes
            vfrDualMinutes
            vfrSoloMinutes
            vfrSimMinutes
            vfrSpicMinutes
            ifrDualMinutes
            ifrSimMinutes
            ifrSpicMinutes
            nightMinutes
            programPhase { id name }
          }
          userProgram { id name programRevision { id name } }
          booking {
            __typename
            ... on SingleStudentBooking { id }
            ... on MultiStudentBooking { id }
          }
          flights { id offBlock onBlock }
          audit { createdAt updatedAt }
        }
      }
    }
  `,
)

/**
 * ADT-04, HJ-084: egy növendék egy programjának (`programAfter` utáni első) elkönyvelt feladatai. A `trainings` csak a
 * kulcs tulajdonosa által oktatottakat adja, a program alatt a más oktatóval repültek is látszanak. Csak a haladáshoz,
 * az utolsó repüléshez és a limitekhez szükséges mezők; értékelést, kommentet nem kér.
 */
export const StudentProgramTrainingsQuery = defineQuery<
  { user: { readonly id: string; readonly userPrograms: Connection<StudentProgram> | null } | null },
  PageVariables & { id: string; programAfter: string | null; changedAfter?: string }
>(
  'StudentProgramTrainings',
  /* GraphQL */ `
    query StudentProgramTrainings($id: String, $programAfter: String, $changedAfter: DateTime, $first: Int, $after: String) {
      user(id: $id) {
        id
        userPrograms(all: true, first: 1, after: $programAfter) {
          ${PAGE_INFO}
          nodes {
            id
            name
            programRevision { id name }
            trainings(all: true, changedAfter: $changedAfter, first: $first, after: $after) {
              ${PAGE_INFO}
              nodes {
                id
                name
                status
                student { id }
                lecture {
                  id
                  name
                  lessonCategory
                  briefingMinutes
                  debriefingMinutes
                  vfrDualMinutes
                  vfrSoloMinutes
                  vfrSimMinutes
                  vfrSpicMinutes
                  ifrDualMinutes
                  ifrSimMinutes
                  ifrSpicMinutes
                  nightMinutes
                }
                flights { id offBlock onBlock }
                audit { createdAt updatedAt }
              }
            }
          }
        }
      }
    }
  `,
)

/** Ennyi növendék haladásának változása derül ki egy kérésből, növendékenként legfeljebb ennyi programmal. */
export const PROGRESS_BATCH_SIZE = 10
const PROGRESS_BATCH_PROGRAMS = 20

type ProgressChange = {
  readonly id: string
  readonly userPrograms: { readonly pageInfo: { readonly hasNextPage: boolean }; readonly nodes: ReadonlyArray<{ readonly trainings: { readonly nodes: readonly unknown[] | null } | null } | null> | null } | null
} | null

/**
 * HJ-086: kinek változott a haladása `changedAfter` óta. Növendékenként egy kérés helyett egyetlen: a feladatokat utána
 * csak attól kell letölteni, akinél van új vagy módosított. Az `own` a kulcs tulajdonosa által oktatott feladatoké.
 */
export const ProgressChangesQuery = defineQuery<Readonly<Record<string, unknown>> & { readonly own: { readonly nodes: readonly unknown[] | null } }, Record<string, unknown>>(
  'ProgressChanges',
  /* GraphQL */ `
    query ProgressChanges($userIds: [Id!], $changedAfter: DateTime, ${slotVariables(PROGRESS_BATCH_SIZE)}) {
      own: trainings(userIds: $userIds, all: true, changedAfter: $changedAfter, first: 1) { nodes { id } }
      ${slots(PROGRESS_BATCH_SIZE, `id userPrograms(all: true, first: ${PROGRESS_BATCH_PROGRAMS}) { pageInfo { hasNextPage } nodes { id trainings(all: true, changedAfter: $changedAfter, first: 1) { nodes { id } } } }`)}
    }
  `,
)

/** A `ProgressChangesQuery` egy helyén van-e változás; amit nem lehet eldönteni (nincs válasz, túl sok program), az igen. */
export function hasProgressChange(slot: unknown): boolean {
  const programs = (slot as ProgressChange | undefined)?.userPrograms
  return !programs || programs.pageInfo.hasNextPage || (programs.nodes ?? []).some((p) => (p?.trainings?.nodes ?? []).length > 0)
}

/**
 * SZB-02: csak a feladatkatalógushoz kellő mezők (feladat és programrevízió). Az iskola
 * összes elkönyvelt feladatán végiglapoz, ezért a teljes `Trainings`-nél jóval kisebb választ ad.
 */
export const TrainingLecturesQuery = defineQuery<
  { trainings: Connection<Pick<Training, 'id' | 'lecture' | 'userProgram'>> },
  PageVariables & { from?: string; to?: string; all?: boolean; changedAfter?: string }
>(
  'TrainingLectures',
  /* GraphQL */ `
    query TrainingLectures($from: DateTime, $to: DateTime, $all: Boolean, $changedAfter: DateTime, $first: Int, $after: String) {
      trainings(from: $from, to: $to, all: $all, changedAfter: $changedAfter, first: $first, after: $after) {
        ${PAGE_INFO}
        nodes {
          id
          lecture {
            id
            name
            lessonCategory
            briefingMinutes
            debriefingMinutes
            vfrDualMinutes
            vfrSoloMinutes
            vfrSimMinutes
            vfrSpicMinutes
            ifrDualMinutes
            ifrSimMinutes
            ifrSpicMinutes
            nightMinutes
            programPhase { id name }
          }
          userProgram { id name programRevision { id name } }
        }
      }
    }
  `,
)
