import type { Settings } from '../../../../src/core/config/schema'
import { createPlanEnv, type PlanEnv } from '../../../../src/core/engine/pipeline/env'
import { invariantViolations, type PlanStage } from '../../../../src/core/engine/pipeline/invariants'
import { applyDecisions, placeAcceptedLater } from '../../../../src/core/engine/pipeline/stages/decisions'
import { resolveFixedConflicts } from '../../../../src/core/engine/pipeline/stages/fixedTimes'
import { placeRecorded } from '../../../../src/core/engine/pipeline/stages/recorded'
import { applyStandbyDecisions, offerStandbys } from '../../../../src/core/engine/pipeline/stages/standby'
import { applyTeamDecisions } from '../../../../src/core/engine/pipeline/stages/teamDecisions'
import { placeByTiers } from '../../../../src/core/engine/pipeline/stages/tiers'
import { createPlanState, type PlanState } from '../../../../src/core/engine/pipeline/state'
import { endStage } from '../../../../src/core/engine/pipeline/trace'
import type { PlanInput } from '../../../../src/core/engine/plan'
import type { Slot } from '../../../../src/core/model/planning'
import { baseSettings, baseSnapshot } from '../../../fixtures/syntheticWeek'

/**
 * A szakaszonkénti egységtesztek (refaktor-terv 3.5) közös eszközei. A tesztek a `plan()`-t nem hívják (az az
 * aranymintába írna), hanem a futás környezetét és állapotát maguk hozzák létre, a vizsgált szakasz előtti
 * szakaszokat a `planOnce` sorrendjében lefuttatják, majd a vizsgált szakaszt külön hívják. A kontextus limit-
 * ellenőrzése az aranymintába nem kerül (a napló osztálypéldány, nem szerializálható). Csak szintetikus adat.
 */

export interface Run {
  readonly env: PlanEnv
  readonly state: PlanState
}

/** A futás környezete és üres állapota a szintetikus hétből; a `partial` felülírja az alapbemenetet. */
export function setup(partial: Partial<PlanInput> & Pick<PlanInput, 'requests'>, firm: ReadonlySet<number> = new Set()): Run {
  const env = createPlanEnv({ snapshot: baseSnapshot(), settings: baseSettings(), decisions: [], ...partial }, firm)
  return { env, state: createPlanState() }
}

/** A `planOnce` szakaszai a futás sorrendjében (`src/core/engine/plan.ts`), a végső összeállítás előtt. */
const STAGES: ReadonlyArray<readonly [Exclude<PlanStage, 'final'>, (env: PlanEnv, state: PlanState) => void]> = [
  ['recorded', placeRecorded],
  ['decisions', applyDecisions],
  ['teamDecisions', applyTeamDecisions],
  ['fixedTimes', resolveFixedConflicts],
  ['tiers', placeByTiers],
  ['acceptedLater', placeAcceptedLater],
  [
    'standby',
    (env, state) => {
      applyStandbyDecisions(env, state)
      offerStandbys(env, state)
    },
  ],
]

/** A megadott szakasz előtti szakaszok, mindegyik végén (`endStage`) a lépésnapló és az invariánsok; `final`: mind. */
export function before({ env, state }: Run, stage: PlanStage): void {
  for (const [name, run] of STAGES) {
    if (name === stage) return
    run(env, state)
    endStage(name, env, state)
  }
}

/** A futás invariánsai a szakasz után (3.4); `final`: minden igénynek helye van. */
export function violations({ env, state }: Run, final = false): string[] {
  return invariantViolations(env, state, final).map((v) => `${v.rule} ${v.requestId}`)
}

/** Az elhelyezett igény helye a kontextusban (a motorpróbával igazodott idővel). */
export function slotOf({ env }: Run, id: string): Slot | undefined {
  const times = env.ctx.occupancy.timesOf(id)
  return times ? env.ctx.slotOf(times, env.byId.get(id)!) : undefined
}

/** Az oktató csak a megadott napokon és időben dolgozik (a többi nap szabad). */
export function workingOnly(windows: Partial<Record<'mon' | 'tue' | 'wed' | 'thu' | 'fri', { start: string; end: string }>>): Settings {
  const s = baseSettings()
  const off = { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null }
  return { ...s, instructor: { ...s.instructor, workWindows: { ...off, ...windows } } }
}
