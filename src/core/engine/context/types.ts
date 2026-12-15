import type { BookingRequest, HardCode, PlanWarning } from '../../model/planning'
import type { LocalDate } from '../../model/time'
import type { SubScores, WeightedResult } from '../scoring'

/** A tervezés kontextusának közös típusai (refaktor-terv 4.1). */

export interface PlanOptions {
  /** A jelölt kezdési időpontok rácsa percben. */
  readonly stepMinutes?: number
  /**
   * A tervezés tényleges pillanata (H20). Ha későbbi a pillanatkép idejénél (például a
   * gyorsítótárból dolgozunk), ennél korábbra nem kerül javaslat.
   */
  readonly now?: string
}

/** Egy foglaltsági intervallum (ütközésvizsgálat): meglévő vagy tervezett foglalás. */
export interface Interval {
  readonly start: number
  readonly end: number
  readonly hard: boolean
  readonly ref: string
  /** Repülésnél a foglalás kezdete motorpróba nélkül (a motorpróba a gépnap függvénye). */
  readonly core?: number
}

/** Egy elhelyezett (vagy standby) foglalás időpontjai. */
export interface Times {
  readonly startMs: number
  readonly endMs: number
  readonly flightStartMs: number
  readonly flightEndMs: number
  readonly resourceId: string | undefined
  readonly classroomId: string | undefined
}

export interface Placement {
  readonly request: BookingRequest
  readonly times: Times
  readonly standby: boolean
  /**
   * Mi rögzített a motorpróba-igazításnál (SZB-05): alapból a repülés kezdete (a foglalás
   * kezdete igazodik), fix időpontú igénynél a foglalás kezdete (a repülés tolódik, Q1).
   */
  readonly keep?: 'flight' | 'start'
  /** Standby elméletnél a párosított repülés igénye (H06). */
  readonly pairedRequestId?: string
}

/**
 * Lefoglalt, de még el nem helyezett idő (a foglaltság `reserve`-je). A `counted` (vállalt figyelmeztetéses döntés) a gép
 * keretébe (HJ-005) és a limitekbe (HJ-012) is beszámít, kivéve az `exemptLimits` szabályait (`all`: egyikben sem).
 */
export type Reservation = Placement & { readonly counted: boolean; readonly exemptLimits: ReadonlySet<string> | 'all' }

/**
 * Minden, ami miatt egy hely nem tiszta: a kizáró feltételek és a jóváhagyást kérő figyelmeztetések fajtája (a kettős
 * foglalás a megfelelő „foglalt” kóddal).
 */
export type ObstacleCode = HardCode | 'instructorUnavailable' | 'studentUnavailable' | 'limit'

export interface Evaluation {
  readonly request: BookingRequest
  readonly times: Times
  readonly date: LocalDate
  readonly leadDays: number
  /** Repülésnél a növendék szerinti nyers időjárás, máskor a „rossz idő” nyers értéke. */
  readonly weatherRaw: number
  /** Van-e előrejelzés a foglalás óráira (A7). */
  readonly weatherKnown: boolean
  /** Ütközik-e egy már tervezett (nem FlightLogger-beli) foglalással (H18). */
  readonly planClash: boolean
  /** Kizáró feltételek megsértése (csak kézi döntésnél maradhat bent). */
  readonly hardViolations: readonly string[]
  /** A kizáró feltételek fajtái (indokláshoz). */
  readonly hardCodes: readonly HardCode[]
  /** A megsértett kizáró feltételek fajtával együtt, a megsértés sorrendjében (hét közbeni figyelés). */
  readonly hardDetails: ReadonlyArray<{ readonly code: HardCode; readonly message: string }>
  /** Jóváhagyást igénylő figyelmeztetés van (limit-túllépés, kettős foglalás, ráérésen kívül). */
  readonly needsApproval: boolean
  /** A jóváhagyást igénylő figyelmeztetések fajtája (a dilemma magyarázatához, HJ-088). */
  readonly approvalCodes: readonly ObstacleCode[]
  readonly warnings: readonly PlanWarning[]
  readonly subScores: SubScores
  weighted: WeightedResult
  /**
   * Ideiglenesen félretett gépóra-keret sértés (HJ-055, csak `provisionalBudget` mellett): a végleges terv mellett dől
   * el, megáll-e a döntés.
   */
  readonly provisionalReserve?: string
}

export type EvaluationMode = 'normal' | 'forced' | 'standby'

export interface EvaluateOptions {
  /**
   * Standby elméletnél: ezek a tervezett foglalások nem számítanak ütközésnek (a párosított
   * repülés és maga az elmélet), H06.
   */
  readonly ignoreRefs?: ReadonlySet<string>
  /**
   * A többi tervezett repülés motorpróbája ideiglenes (kézi döntések alkalmazásakor): a mohó kör
   * egy korábbi repüléssel még elveheti, ezért ütközésnek csak a motorpróba nélküli idő számít.
   */
  readonly provisionalRunUp?: boolean
  /**
   * A vizsgált repülés saját motorpróbája is ideiglenes (HJ-008, kézi döntés visszajátszásakor): az oktatót, a
   * növendéket, a ráérést, a tiltott időszakot és az időablakot a mag-időtől (a repülés előtti briefingtől) nézzük.
   * A végleges időt a motorpróba-igazítás adja; ha a motorpróba megmarad, a terv a döntést szigorúan nézi újra.
   */
  readonly provisionalOwnRunUp?: boolean
  /**
   * A gépóra-keret ellenőrzése is ideiglenes (HJ-055, kézi döntés visszajátszásakor): a várható karbantartás a később
   * elhelyezett, korábbi repülésektől függ (a keret előbb fogyhat el, és a karbantartás után újraindul). A sértés nem
   * kizáró, hanem a `provisionalReserve` mezőbe kerül; ha a végleges terv mellett is megmarad, a terv a döntést
   * szigorúan nézi újra.
   */
  readonly provisionalBudget?: boolean
}
