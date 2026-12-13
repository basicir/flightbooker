import { defineQuery } from '../defineQuery'
import type { BookingStatus, Connection, IdRef, TrainingStatus } from '../types'
import { PAGE_INFO, type PageVariables } from './common'

/**
 * Próbalekérdezések a hibakereső eszközhöz (`npm run lekeres -- haladas`): a `trainings` csak a kulcs tulajdonosa által
 * oktatott feladatokat adja (felderítés, 2026-11-12), ezek más útvonalon keresik ugyanazokat az elkönyvelt feladatokat
 * (ADT-04, K36). A program maga nem használja őket. Nevet, kommentet, értékelést nem kérnek le.
 */

/** Egy elkönyvelt feladat a számoláshoz szükséges mezőkkel. */
export interface ProbeTraining {
  readonly id: string
  readonly status: TrainingStatus
  readonly student: IdRef | null
  readonly instructor: IdRef | null
  readonly lecture: IdRef | null
}

export interface Edges<T> {
  readonly pageInfo: Connection<T>['pageInfo']
  readonly edges: ReadonlyArray<{ readonly cursor: string; readonly node: T | null } | null> | null
}

/** Egy `userProgram` és a benne lapozott feladatok. */
export interface ProbeProgram {
  readonly id: string
  readonly trainings: Connection<ProbeTraining> | null
}

export interface ProbeFlight {
  readonly id: string
  readonly activityRegistration: ({ readonly __typename: string } & Partial<ProbeTraining>) | null
}

export interface ProbeBooking {
  readonly __typename: string
  readonly id: string
  readonly status: BookingStatus
  readonly instructor?: IdRef | null
  readonly student?: IdRef | null
  readonly students?: ReadonlyArray<IdRef | null>
  readonly registration?: ProbeTraining | null
  readonly registrations?: ReadonlyArray<ProbeTraining | null> | null
}

const TRAINING_FIELDS = 'id status student { id } instructor { id } lecture { id }'

/**
 * A mostani nézet: a növendék látható feladatai a programjuk azonosítójával. Az élek kurzora azért kell, hogy a
 * következő lekérdezés pontosan egy kiválasztott feladatból léphessen a programra.
 */
export const ProbeOwnTrainingsQuery = defineQuery<
  { trainings: Edges<ProbeTraining & { readonly userProgram: IdRef | null }> },
  PageVariables & { userIds: string[] }
>(
  'ProbeOwnTrainings',
  /* GraphQL */ `
    query ProbeOwnTrainings($userIds: [Id!], $first: Int, $after: String) {
      trainings(userIds: $userIds, all: true, first: $first, after: $after) {
        ${PAGE_INFO}
        edges { cursor node { ${TRAINING_FIELDS} userProgram { id } } }
      }
    }
  `,
)

/** 1. út: egy látható feladatból (`seedAfter` utáni első) a programjára, onnan a program összes feladatára. */
export const ProbeTrainingProgramQuery = defineQuery<
  { trainings: { readonly nodes: ReadonlyArray<{ readonly id: string; readonly userProgram: ProbeProgram | null } | null> | null } },
  PageVariables & { userIds: string[]; seedAfter: string | null; all?: boolean }
>(
  'ProbeTrainingProgram',
  /* GraphQL */ `
    query ProbeTrainingProgram($userIds: [Id!], $seedAfter: String, $all: Boolean, $first: Int, $after: String) {
      trainings(userIds: $userIds, all: true, first: 1, after: $seedAfter) {
        nodes {
          id
          userProgram {
            id
            trainings(all: $all, first: $first, after: $after) {
              ${PAGE_INFO}
              nodes { ${TRAINING_FIELDS} }
            }
          }
        }
      }
    }
  `,
)

/** 2. út, első lépés: a növendék adatlapjáról a programjai. */
export const ProbeUserProgramsQuery = defineQuery<
  { user: { readonly id: string; readonly userPrograms: Edges<IdRef> | null } | null },
  PageVariables & { id: string; all?: boolean }
>(
  'ProbeUserPrograms',
  /* GraphQL */ `
    query ProbeUserPrograms($id: String, $all: Boolean, $first: Int, $after: String) {
      user(id: $id) {
        id
        userPrograms(all: $all, first: $first, after: $after) {
          ${PAGE_INFO}
          edges { cursor node { id } }
        }
      }
    }
  `,
)

/** 2. út, második lépés: egy program (`seedAfter` utáni első) feladatai. */
export const ProbeUserProgramTrainingsQuery = defineQuery<
  { user: { readonly id: string; readonly userPrograms: { readonly nodes: ReadonlyArray<ProbeProgram | null> | null } | null } | null },
  PageVariables & { id: string; seedAfter: string | null; all?: boolean }
>(
  'ProbeUserProgramTrainings',
  /* GraphQL */ `
    query ProbeUserProgramTrainings($id: String, $seedAfter: String, $all: Boolean, $first: Int, $after: String) {
      user(id: $id) {
        id
        userPrograms(all: $all, first: 1, after: $seedAfter) {
          nodes {
            id
            trainings(all: $all, first: $first, after: $after) {
              ${PAGE_INFO}
              nodes { ${TRAINING_FIELDS} }
            }
          }
        }
      }
    }
  `,
)

/** 3/a út: a növendék repüléseiből a hozzájuk tartozó feladat. */
export const ProbeUserFlightsQuery = defineQuery<
  { user: { readonly id: string; readonly flights: Connection<ProbeFlight> | null } | null },
  PageVariables & { id: string; from: string; to: string }
>(
  'ProbeUserFlights',
  /* GraphQL */ `
    query ProbeUserFlights($id: String, $from: DateTime, $to: DateTime, $first: Int, $after: String) {
      user(id: $id) {
        id
        flights(from: $from, to: $to, all: true, first: $first, after: $after) {
          ${PAGE_INFO}
          nodes { id activityRegistration { __typename ... on Training { ${TRAINING_FIELDS} } } }
        }
      }
    }
  `,
)

/** 3/b út: a gépek repüléseiből a hozzájuk tartozó feladat; minta, gépenként legfeljebb 25 repülés. */
export const ProbeAircraftFlightsQuery = defineQuery<
  { aircraft: Connection<{ readonly id: string; readonly flights: { readonly nodes: ReadonlyArray<ProbeFlight | null> | null } | null }> },
  PageVariables & { from: string; to: string }
>(
  'ProbeAircraftFlights',
  /* GraphQL */ `
    query ProbeAircraftFlights($from: DateTime, $to: DateTime, $first: Int, $after: String) {
      aircraft(first: $first, after: $after) {
        ${PAGE_INFO}
        nodes {
          id
          flights(from: $from, to: $to, all: true, first: 25) {
            nodes { id activityRegistration { __typename ... on Training { ${TRAINING_FIELDS} } } }
          }
        }
      }
    }
  `,
)

/** 4. út: a repülési foglalásokból (más oktatóéból is) az elkönyvelt feladat. */
export const ProbeBookingRegistrationsQuery = defineQuery<{ bookings: Connection<ProbeBooking> }, PageVariables & { from: string; to: string }>(
  'ProbeBookingRegistrations',
  /* GraphQL */ `
    query ProbeBookingRegistrations($from: DateTime, $to: DateTime, $first: Int, $after: String) {
      bookings(from: $from, to: $to, all: true, subtypes: [SINGLE_STUDENT, MULTI_STUDENT], first: $first, after: $after) {
        ${PAGE_INFO}
        nodes {
          __typename
          ... on Booking { id status }
          ... on SingleStudentBooking { instructor { id } student { id } registration { ${TRAINING_FIELDS} } }
          ... on MultiStudentBooking { instructor { id } students { id } registrations { ${TRAINING_FIELDS} } }
        }
      }
    }
  `,
)
