import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildSchema, Kind, parse, validate } from 'graphql'
import { describe, expect, it } from 'vitest'
import { CATALOG_PAGE_SIZE } from '../../../../src/main/data/refresh/catalog'
import { BOOKINGS_PAGE_SIZE } from '../../../../src/main/data/refresh/bookings'
import { ALL_QUERIES, AvailabilityBatchQuery, BookingIdsQuery, BookingsQuery, FleetQuery, FlightsQuery, ProgressChangesQuery, StudentProgramTrainingsQuery, TrainingLecturesQuery, TrainingsQuery, UsersByRoleQuery } from '../../../../src/main/net/flightLogger/queries'

const SCHEMA_PATH = join(__dirname, '../../../../docs/schema.graphql')

import { estimateComplexity, MAX_COMPLEXITY } from '../../../fixtures/queryComplexity'
import { slotValues } from '../../../../src/main/net/flightLogger/queries/common'

describe('rögzített FlightLogger-lekérdezések', () => {
  it.each(ALL_QUERIES.map((q) => [q.name, q] as const))('%s: egyetlen query művelet, a nevével', (name, query) => {
    const document = parse(query.source)
    const operations = document.definitions.filter((d) => d.kind === Kind.OPERATION_DEFINITION)
    expect(operations).toHaveLength(1)
    expect(operations[0]!.operation).toBe('query')
    expect(operations[0]!.name?.value).toBe(name)
  })

  it('a lekérdezések nevei egyediek', () => {
    const names = ALL_QUERIES.map((q) => q.name)
    expect(new Set(names).size).toBe(names.length)
  })

  // A séma a felderítés után kerül a docs/schema.graphql-be; addig ez a teszt kimarad.
  it.skipIf(!existsSync(SCHEMA_PATH))('mind érvényes a FlightLogger sémája szerint', () => {
    const schema = buildSchema(readFileSync(SCHEMA_PATH, 'utf8'))
    for (const query of ALL_QUERIES) {
      expect(validate(schema, parse(query.source)).map((e) => `${query.name}: ${e.message}`)).toEqual([])
    }
  })

  // HJ-086: a nagyobb lapok és a közös kérések is férjenek bele a FlightLogger korlátjába (5000 pont).
  const ids = Array.from({ length: 10 }, (_, i) => `n${i}`)
  it.each([
    ['Fleet', FleetQuery.source, { first: 100 }],
    ['Bookings', BookingsQuery.source, { first: BOOKINGS_PAGE_SIZE }],
    ['BookingIds', BookingIdsQuery.source, { first: 1000 }],
    ['UsersByRole', UsersByRoleQuery.source, { first: 500 }],
    ['TrainingLectures', TrainingLecturesQuery.source, { first: CATALOG_PAGE_SIZE }],
    ['Trainings', TrainingsQuery.source, { first: 100 }],
    ['StudentProgramTrainings', StudentProgramTrainingsQuery.source, { first: 100 }],
    ['Flights', FlightsQuery.source, { first: 500 }],
    ['AvailabilityBatch', AvailabilityBatchQuery.source, slotValues(10, ids)],
    ['ProgressChanges', ProgressChangesQuery.source, slotValues(10, ids)],
  ] as const)('%s: a használt lapmérettel az összetettségi korlát alatt marad', (_name, source, variables) => {
    const points = estimateComplexity(source, variables)
    expect(points).toBeGreaterThan(5)
    expect(points).toBeLessThanOrEqual(MAX_COMPLEXITY)
  })
})
