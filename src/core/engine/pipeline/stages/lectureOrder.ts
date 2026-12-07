import type { Evaluation, Times } from '../../context'
import type { BookingRequest } from '../../../model/planning'
import type { TeamLayout } from '../../teams'
import type { PlanEnv } from '../env'
import { keepFor, priorityOf } from '../helpers'
import { movePlaced, type Placed, type PlanState } from '../state'

/** Legfeljebb ennyi kör (egy körben minden fordított pár egyszer jön szóba). */
const MAX_ROUNDS = 6

/** Egy elhelyezési egység: egy igény, vagy egy közös briefing csapat minden tagja. */
interface Unit {
  readonly teamId?: string
  /** Növendékenként a tag. */
  readonly byStudent: ReadonlyMap<string, string>
}

/**
 * 3c. Feladatsorrend döntetlennél (a felhasználó döntése, 2026-12-08). Ha egy növendék két órája a feladatsorral
 * (`lectureOrder`) ellentétes sorrendben került a hétre, a motor felcseréli a helyüket, ha:
 * - mindkettő a motor elhelyezése (nem döntés, nem dilemma, nem rögzített, nem standby), azonos elsőbbséggel;
 * - csapatnál a teljes csapat cserél: a két csapat növendékei azonosak, és mindegyiknél fordított a sorrend;
 * - a párok ideje egyforma (fajta, briefing, fő rész, debriefing), így a hét többi foglalása nem változik;
 * - a csere után mindegyik tiszta (kizáró feltétel és jóváhagyást kérő figyelmeztetés nélkül), és a pontjuk összege nem
 *   csökken.
 * Ahol a fordított sorrend bármiért jobb (más hosszú szabad hely, időjárás, gép), ott marad.
 */
export function orderTies(env: PlanEnv, state: PlanState): void {
  const orders = env.input.lectureOrder ?? []
  if (orders.length === 0) return
  const rank = new Map<string, number>()
  for (const list of orders) list.forEach((id, i) => rank.set(id, i))
  for (let round = 0; round < MAX_ROUNDS; round++) {
    let swapped = false
    for (const list of orders) {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const early = list[i]!
          const late = list[j]!
          const te = startOf(env, early)
          const tl = startOf(env, late)
          if (te === undefined || tl === undefined || te <= tl) continue
          const a = unitOf(env, state, early)
          const b = unitOf(env, state, late)
          if (a && b && trySwap(env, state, rank, a, b)) swapped = true
        }
      }
    }
    if (!swapped) return
  }
}

const startOf = (env: PlanEnv, id: string): number | undefined => env.ctx.occupancy.timesOf(id)?.startMs

/** A motor által szabadon mozgatható egység, amelynek az igény tagja; `undefined`, ha nem mozgatható. */
function unitOf(env: PlanEnv, state: PlanState, id: string): Unit | undefined {
  const movable = (rid: string): boolean => {
    const p = state.placed.get(rid)
    return p !== undefined && p.decidedBy === 'engine' && !p.dilemmaId && !p.standby && !p.recorded && !state.recordedIds.has(rid)
  }
  const studentOf = (rid: string): string | undefined => {
    const r = env.byId.get(rid)
    return r && r.studentIds.length === 1 ? r.studentIds[0] : undefined
  }
  const teamId = env.teamOf.get(id)
  const team = teamId !== undefined ? env.teamsById.get(teamId) : undefined
  if (teamId !== undefined && !team) return undefined
  const ids = team ? team.members.map((m) => m.id) : [id]
  if (team && !state.teamLayouts.has(team.id)) return undefined
  const byStudent = new Map<string, string>()
  for (const rid of ids) {
    const s = studentOf(rid)
    if (!s || byStudent.has(s) || !movable(rid)) return undefined
    byStudent.set(s, rid)
  }
  return team ? { teamId: team.id, byStudent } : { byStudent }
}

const sameDurations = (x: BookingRequest, y: BookingRequest): boolean =>
  x.kind === y.kind && x.durations.briefing === y.durations.briefing && x.durations.main === y.durations.main && x.durations.debriefing === y.durations.debriefing

const sameSpan = (x: Times, y: Times): boolean =>
  x.endMs - x.startMs === y.endMs - y.startMs && x.flightStartMs - x.startMs === y.flightStartMs - y.startMs && x.flightEndMs - x.flightStartMs === y.flightEndMs - y.flightStartMs

/** Az `a` egység (a sorban korábbi órák) a `b` helyére, a `b` az `a` helyére, ha a feltételek teljesülnek. */
function trySwap(env: PlanEnv, state: PlanState, rank: ReadonlyMap<string, number>, a: Unit, b: Unit): boolean {
  const { ctx, byId } = env
  if ((a.teamId === undefined) !== (b.teamId === undefined) || (a.teamId !== undefined && a.teamId === b.teamId)) return false
  if (a.byStudent.size !== b.byStudent.size) return false
  const pairs: Array<{ readonly x: string; readonly y: string }> = []
  for (const [student, x] of a.byStudent) {
    const y = b.byStudent.get(student)
    if (!y) return false
    const rx = rank.get(x)
    const ry = rank.get(y)
    if (rx === undefined || ry === undefined || rx >= ry) return false
    const rqx = byId.get(x)!
    const rqy = byId.get(y)!
    if (!sameDurations(rqx, rqy) || priorityOf(env, rqx) !== priorityOf(env, rqy)) return false
    const tx = ctx.occupancy.timesOf(x)
    const ty = ctx.occupancy.timesOf(y)
    if (!tx || !ty || !sameSpan(tx, ty)) return false
    pairs.push({ x, y })
  }
  const ids = pairs.flatMap((p) => [p.x, p.y])
  const original = new Map(ids.map((id) => [id, ctx.occupancy.timesOf(id)!]))
  const score = (e: Evaluation | undefined, id: string): number | undefined => {
    if (!e) return undefined
    const scarcity = state.placed.get(id)!.evaluation.subScores.scarcity
    if (scarcity !== undefined) ctx.evaluator.setScarcity(e, scarcity)
    return e.weighted.weightedSum
  }
  const before = ids.map((id) => score(ctx.reevaluate(id), id))
  if (before.some((v) => v === undefined)) return false
  const target = new Map<string, Times>()
  for (const { x, y } of pairs) {
    target.set(x, original.get(y)!)
    target.set(y, original.get(x)!)
  }
  const place = (times: ReadonlyMap<string, Times>): void => {
    for (const id of ids) ctx.occupancy.unplace(id)
    for (const id of ids) {
      const request = byId.get(id)!
      ctx.occupancy.place({ request, times: times.get(id)!, standby: false, ...(a.teamId === undefined ? { keep: keepFor(request, 'engine') } : {}) })
    }
  }
  place(target)
  const after = ids.map((id) => ctx.reevaluate(id))
  const sum = (values: ReadonlyArray<number | undefined>): number => values.reduce<number>((s, v) => s + (v ?? 0), 0)
  const clean = after.every((e) => e !== undefined && e.hardViolations.length === 0 && !e.needsApproval)
  const afterScores = after.map((e, k) => score(e, ids[k]!))
  if (!clean || sum(afterScores) < sum(before) - 1e-9) {
    place(original)
    return false
  }
  ids.forEach((id, k) => {
    const p: Placed = state.placed.get(id)!
    movePlaced(state, id, { ...p, evaluation: after[k]! })
  })
  if (a.teamId !== undefined && b.teamId !== undefined) {
    const la = state.teamLayouts.get(a.teamId)!
    const lb = state.teamLayouts.get(b.teamId)!
    const toA = new Map(pairs.map(({ x, y }) => [y, x]))
    const toB = new Map(pairs.map(({ x, y }) => [x, y]))
    state.teamLayouts.set(a.teamId, remap(lb, toA))
    state.teamLayouts.set(b.teamId, remap(la, toB))
  }
  return true
}

/** Az elrendezés a másik csapat tagjaival (növendékenként). */
function remap(layout: TeamLayout, ids: ReadonlyMap<string, string>): TeamLayout {
  const to = (id: string): string => ids.get(id) ?? id
  return {
    startMs: layout.startMs,
    endMs: layout.endMs,
    times: new Map([...layout.times].map(([id, t]) => [to(id), t])),
    units: layout.units.map((u) => ({ ...u, requestIds: u.requestIds.map(to) })),
  }
}
