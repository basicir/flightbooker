import { AircraftAvailabilitiesQuery, AircraftQuery } from './aircraft'
import { BookingsQuery } from './bookings'
import { ClassesQuery, ClassroomsQuery } from './classrooms'
import { FlightsQuery, LogbookEntriesQuery, LogbookSummationQuery } from './flights'
import { IntrospectionQuery } from './introspection'
import { ProgramsQuery, StudentProgramTrainingsQuery, TrainingLecturesQuery, TrainingsQuery, UserProgramsQuery } from './programs'
import {
  ProbeAircraftFlightsQuery,
  ProbeBookingRegistrationsQuery,
  ProbeOwnTrainingsQuery,
  ProbeTrainingProgramQuery,
  ProbeUserFlightsQuery,
  ProbeUserProgramsQuery,
  ProbeUserProgramTrainingsQuery,
} from './progressProbe'
import { SubjectCategoriesQuery, TheoryProgramsQuery } from './theory'
import { UserAvailabilitiesQuery, UserLookupQuery, UsersByRoleQuery } from './users'
import { ViewerQuery } from './viewer'

export {
  AircraftAvailabilitiesQuery,
  AircraftQuery,
  BookingsQuery,
  ClassesQuery,
  ClassroomsQuery,
  FlightsQuery,
  IntrospectionQuery,
  LogbookEntriesQuery,
  LogbookSummationQuery,
  ProbeAircraftFlightsQuery,
  ProbeBookingRegistrationsQuery,
  ProbeOwnTrainingsQuery,
  ProbeTrainingProgramQuery,
  ProbeUserFlightsQuery,
  ProbeUserProgramsQuery,
  ProbeUserProgramTrainingsQuery,
  ProgramsQuery,
  StudentProgramTrainingsQuery,
  SubjectCategoriesQuery,
  TheoryProgramsQuery,
  TrainingLecturesQuery,
  TrainingsQuery,
  UserAvailabilitiesQuery,
  UserLookupQuery,
  UserProgramsQuery,
  UsersByRoleQuery,
  ViewerQuery,
}

/** Minden rögzített lekérdezés; a tesztek és a felderítés sémavalidációja ezen fut végig. */
export const ALL_QUERIES = [
  ViewerQuery,
  AircraftQuery,
  AircraftAvailabilitiesQuery,
  BookingsQuery,
  UsersByRoleQuery,
  UserLookupQuery,
  UserAvailabilitiesQuery,
  ClassroomsQuery,
  ClassesQuery,
  ProgramsQuery,
  TheoryProgramsQuery,
  SubjectCategoriesQuery,
  UserProgramsQuery,
  TrainingsQuery,
  StudentProgramTrainingsQuery,
  TrainingLecturesQuery,
  FlightsQuery,
  LogbookEntriesQuery,
  LogbookSummationQuery,
  ProbeAircraftFlightsQuery,
  ProbeBookingRegistrationsQuery,
  ProbeOwnTrainingsQuery,
  ProbeTrainingProgramQuery,
  ProbeUserFlightsQuery,
  ProbeUserProgramsQuery,
  ProbeUserProgramTrainingsQuery,
  IntrospectionQuery,
] as const
