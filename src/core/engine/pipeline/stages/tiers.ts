import type { ActiveTeam } from '../../teams'
import type { PlanEnv } from '../env'
import { priorityOf } from '../helpers'
import type { PlanState } from '../state'
import { placeGreedy } from './greedy'
import { orderTies } from './lectureOrder'
import { repairLocally, retryUnplaced } from './localRepair'
import { makeRoom } from './makeRoom'
import { placeTeamsOf } from './teamPlacement'

/**
 * 2b–3. Elsőbbségi rétegek (ELS-01, ELS-02): rétegenként, a legfontosabbal kezdve a réteg közös briefing
 * csapatai, mohó elhelyezése, helyi javítása, ismétlő köre és átrendezése. Egy kevésbé fontos réteg így nem veheti el egy
 * fontosabb igény helyét, és a helyén sem változtat (a helyi javítás, az ismétlő kör és az átrendezés is csak a saját
 * rétegét mozgatja). Az első réteg a fix időpontú igényeket is elhelyezi, elsőbbségtől függetlenül.
 */
export function placeByTiers(env: PlanEnv, state: PlanState): void {
  const { input, requests, teamSetup, teamOf } = env
  const { placed, deferred, blockedFromLoop, recordedIds } = state
  // Elsőbbség (ELS-01, ELS-02): 1 a legfontosabb. A rétegek a legfontosabbal kezdve sorra kerülnek;
  // ha minden igény azonos elsőbbségű (alapeset), egyetlen réteg van, és a terv a korábbival azonos.
  const requestTiers = [...new Set(requests.map((r) => priorityOf(env, r)))].sort((a, b) => a - b)
  /** A csapat elsőbbsége a legfontosabb tagjáé (ELS-04). */
  const teamTier = (team: ActiveTeam): number => (team.members.length > 0 ? Math.min(...team.members.map((m) => priorityOf(env, m))) : (requestTiers[0] ?? input.settings.defaults.requestPriority))
  const tiers = [...new Set([...requestTiers, ...teamSetup.teams.map(teamTier)])].sort((a, b) => a - b)

  // 2b. Közös briefing csapatok (KBR-07).
  // A csapat a legnagyobb tétel, ezért a fix időpontok után, a réteg többi igénye előtt kerül helyre. A
  // fix időpontú igények ideje addig le van foglalva (az oktató és a növendék), hogy a csapat ne
  // vegye el. Jelöltek: közös kezdés × gépkiosztás; a legjobb tiszta jelöltek közül az első,
  // amely a csapattársakkal együtt (limitek) is tiszta marad.
  const fixedReserved = requests.filter((r) => r.timing?.kind === 'fixed' && !placed.has(r.id) && !deferred.has(r.id) && !recordedIds.has(r.id) && !blockedFromLoop.has(r.id) && !teamOf.has(r.id))

  for (const [pass, tier] of tiers.entries()) {
    placeTeamsOf(env, state, tier, pass === 0, teamTier, fixedReserved)
    const remaining = new Set(
      requests
        .filter((r) => !placed.has(r.id) && !deferred.has(r.id) && !blockedFromLoop.has(r.id) && !recordedIds.has(r.id) && !teamOf.has(r.id))
        .filter((r) => (r.timing?.kind === 'fixed' ? pass === 0 : priorityOf(env, r) === tier))
        .map((r) => r.id),
    )
    /** A réteg igényei: a helyi javítás és az ismétlő kör csak ezeket mozgatja. */
    const members = new Set(remaining)

    // 3. Mohó elhelyezés dilemma-felismeréssel (7.1, 9.1)
    placeGreedy(env, state, remaining)

    // Helyi javítás (7.1)
    repairLocally(env, state, members)

    // Ismétlő kör (A1)
    retryUnplaced(env, state, members)

    // Átrendezés (HJ-087): aki így is dilemmába kerülne, annak a réteg áttehető igényei adnak helyet
    makeRoom(env, state, members)
  }

  // Feladatsorrend döntetlennél: az egyenértékű helyeken a növendék órái a feladatsor szerint (2026-12-08)
  orderTies(env, state)
}
