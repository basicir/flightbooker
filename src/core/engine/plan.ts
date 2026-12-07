import type { Settings } from '../config/schema'
import type { BookingRequest, Decision, PlanResult, Slot } from '../model/planning'
import type { Snapshot } from '../model/snapshot'
import type { PlannedChange, RecordedEntry } from './bookingLink'
import type { PlanOptions } from './context'
import { createPlanEnv } from './pipeline/env'
import { createPlanState } from './pipeline/state'
import { endStage } from './pipeline/trace'
// A tervezési futás szakaszai, a futás sorrendjében (refaktor-terv 3.3).
import { placeRecorded } from './pipeline/stages/recorded'
import { applyDecisions, placeAcceptedLater } from './pipeline/stages/decisions'
import { applyTeamDecisions } from './pipeline/stages/teamDecisions'
import { resolveFixedConflicts } from './pipeline/stages/fixedTimes'
import { placeByTiers } from './pipeline/stages/tiers'
import { applyStandbyDecisions, offerStandbys } from './pipeline/stages/standby'
import { buildProposals, finalPlacements, unfirmDecisions } from './pipeline/stages/proposals'
import { planWarnings } from './pipeline/stages/warnings'
import { assemble } from './pipeline/stages/assemble'

/**
 * A foglalási motor (7. és 9. fejezet). Egyetlen determinisztikus, tiszta függvény:
 * a dilemmák élő frissítése (TRV-08), a döntés visszavonása (TRV-12) és a hét közbeni
 * újratervezés (TRV-18) mind ugyanennek a függvénynek az újrafuttatása más döntéslistával.
 *
 * Mohó elhelyezés: mindig a legnehezebben elhelyezhető igény kerül sorra (7.1), a
 * legjobb helyére. Ha egy másik igény ugyanazt a helyet akarja, és a súlyozott előny a
 * dilemma-küszöb alatt van, dilemma keletkezik (9.1); az ajánlás ideiglenesen elhelyeződik,
 * hogy a további tervezés következetes maradjon.
 *
 * A szövegekben a `«req:ID»` jelölőt a felület cseréli a növendék nevére és a feladatra.
 */

export interface PlanInput {
  readonly snapshot: Snapshot
  readonly settings: Settings
  readonly requests: readonly BookingRequest[]
  readonly decisions: readonly Decision[]
  /**
   * A rögzítési listán „rögzítve” jelölt igények a rögzítéskori helyükkel (H02). Ha a
   * FlightLoggerben már megvan a foglalás, az igény kimarad a tervezésből; ha még nincs
   * (a frissítés előtt), a hely le van zárva. A párosítás szabályai: `linkBookings`.
   */
  readonly recorded?: readonly RecordedEntry[]
  /**
   * FlightLogger-jelölések (9.7): az igénynek már van FlightLogger-foglalása, amelyet a terv
   * szerinti helyre át kell írni, vagy (halasztott igénynél) le kell mondani. Az igény rendes
   * tervezett tétel; a régi FlightLogger-hely nem foglal.
   */
  readonly changes?: readonly PlannedChange[]
  /**
   * Feladatsorrend (ELS-05): növendékenként az automatikus feladatú igények sorban
   * (`lectureSequences`). A motor időben is ezt a sorrendet tartja.
   */
  readonly sequences?: ReadonlyArray<readonly string[]>
  /**
   * Feladatsorrend döntetlen-feloldáshoz (`lectureOrder`, a kézi feladatokkal együtt): ha egy növendék két egyenértékű
   * órája a feladatsorral ellentétes sorrendben kerül a hétre, és a csere semmit nem ront, a motor felcseréli őket.
   */
  readonly lectureOrder?: ReadonlyArray<readonly string[]>
  /** A FlightLogger-importba kiküldött új foglalások helye (FLI-08, `markExported`). */
  readonly exported?: ReadonlyArray<{ readonly requestId: string; readonly slot: Slot }>
  readonly options?: PlanOptions
}

// A bemenetből számolt halasztások és FlightLogger-jelölések (a figyelés és a felület is használja).
export { deferredRequestIds, effectiveChanges } from './pipeline/env'
// A figyelés és a felderítés is használja.
export { differences, orderDilemmas, warningSeverity } from './pipeline/helpers'

export function plan(input: PlanInput): PlanResult {
  // A kézi döntés saját motorpróbája (HJ-008) és gépóra-kerete (HJ-055) az 1. lépésben ideiglenes: mindkettő a mohó
  // körben később elhelyezett, korábbi repülésektől függ. Ha a végleges terv mellett sem tiszta (vállalt döntésnél:
  // tervbeli ütközés), a döntést szigorúan nézzük újra, ahogy a mag-idő előtt: így megdől, nem kerül ütközéssel vagy
  // a keretet túllépve a tervbe. Döntésenként legfeljebb egyszer, ezért véges.
  let firm = new Set<number>()
  for (;;) {
    const run = planOnce(input, firm)
    if (run.kind === 'done') return run.result
    firm = new Set([...firm, ...run.indexes])
  }
}

/** Egy tervezési futás eredménye, vagy a szigorúan újranézendő döntések indexei (HJ-008, HJ-055). */
type PlanRun = { readonly kind: 'done'; readonly result: PlanResult } | { readonly kind: 'firm'; readonly indexes: readonly number[] }

function planOnce(input: PlanInput, firm: ReadonlySet<number>): PlanRun {
  // A futás környezete (FlightLogger-párosítás, kontextus, igények, csapatok) és menet közbeni állapota (3.1). A
  // szakaszok utáni `endStage` a lépésnapló bejegyzéseit a szakaszhoz köti (trace.ts, 3.6), és csak figyelő mellett
  // ellenőriz (invariants.ts, 3.4); a futás eredményére egyik sem hat.
  const env = createPlanEnv(input, firm)
  const state = createPlanState()

  // 0. A FlightLoggerben már meglévő igények (H02, 9.6)
  placeRecorded(env, state)
  endStage('recorded', env, state)

  // 1. Oktatói döntések (TRV-06, TRV-12)
  applyDecisions(env, state)
  endStage('decisions', env, state)

  // 1b. Csapatdöntések (KBR-07)
  applyTeamDecisions(env, state)
  endStage('teamDecisions', env, state)

  // 2. Fix időpontok ütközése (9.1)
  resolveFixedConflicts(env, state)
  endStage('fixedTimes', env, state)

  // 2b–3. Elsőbbségi rétegek (ELS-02): csapatok, mohó elhelyezés, helyi javítás, ismétlő kör
  placeByTiers(env, state)
  endStage('tiers', env, state)

  // 3b. A vállalt figyelmeztetéses döntések (LIM-02, 8.4)
  placeAcceptedLater(env, state)
  endStage('acceptedLater', env, state)

  // 4. Standby elmélet zsúfolt héten (SZB-15, HJ-072): előbb a döntések, aztán a lehetőségek a „nincs hely” dilemmákban
  applyStandbyDecisions(env, state)
  offerStandbys(env, state)
  endStage('standby', env, state)

  // 5. Javaslatok: a végleges terv szerinti értékelésekkel. Az ideiglenes ellenőrzéssel megállt döntés, ha a végleges
  // terv mellett sem tiszta, szigorúan újra (HJ-008, HJ-055).
  const placedList = finalPlacements(env, state)
  const notFirm = unfirmDecisions(state, placedList)
  if (notFirm.length > 0) return { kind: 'firm', indexes: notFirm }
  const { proposals, completedMoves } = buildProposals(env, state, placedList)

  // Általános figyelmeztetések (NOV-08, ERF-05, A6, A10, ERF-04, KBR-05)
  const warnings = planWarnings(env, proposals)

  // A futás végén minden igénynek pontosan egy helye van (3.4; csak a tesztekben ellenőrizve), és a
  // figyelő megkapja a lépésnaplót (3.6).
  endStage('final', env, state)

  return { kind: 'done', result: assemble(env, state, proposals, warnings, completedMoves) }
}
