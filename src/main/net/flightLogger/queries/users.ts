import { defineQuery } from '../defineQuery'
import type { Connection, User, UserAvailability, UserRole } from '../types'
import { PAGE_INFO, slots, slotVariables, type PageVariables } from './common'

/** ADT-02: felhasználók szerepkör szerint (a szerepkör csak szűrőként érhető el). */
export const UsersByRoleQuery = defineQuery<
  { users: Connection<User> },
  PageVariables & { roles: UserRole[]; changedAfter?: string }
>(
  'UsersByRole',
  /* GraphQL */ `
    query UsersByRole($roles: [UserRoleEnum!], $changedAfter: DateTime, $first: Int, $after: String) {
      users(roles: $roles, changedAfter: $changedAfter, first: $first, after: $after) {
        ${PAGE_INFO}
        nodes {
          id
          callSign
          firstName
          lastName
        }
      }
    }
  `,
)

/**
 * Egy felhasználó keresése e-mail-cím vagy hívójel szerint (pontos egyezés). A hibakereső
 * lekérdező eszköz használja (`npm run lekeres`), hogy a növendéket az azonosítója nélkül is meg
 * lehessen adni; az e-mail-címet nem kéri le, csak szűr vele.
 */
export const UserLookupQuery = defineQuery<{ users: Connection<Pick<User, 'id' | 'callSign' | 'firstName' | 'lastName'>> }, PageVariables & { email?: string; callSign?: string }>(
  'UserLookup',
  /* GraphQL */ `
    query UserLookup($email: String, $callSign: String, $first: Int, $after: String) {
      users(email: $email, callSign: $callSign, first: $first, after: $after) {
        ${PAGE_INFO}
        nodes {
          id
          callSign
          firstName
          lastName
        }
      }
    }
  `,
)

/** Ennyi személy ráérése jön egy kérésben, személyenként legfeljebb ennyi eseménnyel (a többi egyenként, lapozva). */
export const AVAILABILITY_BATCH_SIZE = 10
export const AVAILABILITY_BATCH_EVENTS = 50

type BatchUser = { readonly id: string; readonly availabilities: Connection<UserAvailability> } | null

/**
 * ADT-02, SZB-03, HJ-086: több személy ráérése egy kérésben (személyenként egy kérés helyett). A lekérdezés szövege
 * rögzített: tíz hely van benne, és a `has…` változó kapcsolja be, amelyik kell.
 */
export const AvailabilityBatchQuery = defineQuery<Readonly<Record<string, BatchUser>>, Record<string, unknown>>(
  'AvailabilityBatch',
  /* GraphQL */ `
    query AvailabilityBatch($from: DateTime, $to: DateTime, ${slotVariables(AVAILABILITY_BATCH_SIZE)}) {
      ${slots(AVAILABILITY_BATCH_SIZE, `id availabilities(from: $from, to: $to, first: ${AVAILABILITY_BATCH_EVENTS}) { ${PAGE_INFO} nodes { startsAt endsAt unavailable } }`)}
    }
  `,
)

/** ADT-02, SZB-03: egy felhasználó ráérései. Az iskolánál külön engedélyezendő funkció. */
export const UserAvailabilitiesQuery = defineQuery<
  { user: { id: string; availabilities: Connection<UserAvailability> } | null },
  PageVariables & { id: string; from: string; to: string }
>(
  'UserAvailabilities',
  /* GraphQL */ `
    query UserAvailabilities($id: String, $from: DateTime, $to: DateTime, $first: Int, $after: String) {
      user(id: $id) {
        id
        availabilities(from: $from, to: $to, first: $first, after: $after) {
          ${PAGE_INFO}
          nodes { startsAt endsAt unavailable }
        }
      }
    }
  `,
)
