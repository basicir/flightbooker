import type { LocalDate } from '../model/time'
import type { ObstacleCode } from './context'
import type { SlotCandidate, SlotGrid } from './explore'

/**
 * Miért nem jók az üresnek látszó idők (9.2, HJ-088). A tervezet idővonalán csak az oktató foglalásai látszanak, a gép, a
 * növendék és a limitek nem; a figyelmeztetéses és a „nincs hely” dilemma ezért megmondja, mi akadályoz az oktató szabad
 * idejében. Az időpont-térkép jelöltjeiből számol, így ugyanazt mutatja, mint a térkép. Tiszta függvény.
 */

/** Kezdések egy napon, megszakítás nélkül: az első és az utolsó, helyi percekben (a fő rész kezdete). */
export interface FreeTimeSpan {
  readonly date: LocalDate
  readonly fromMinutes: number
  readonly toMinutes: number
}

export interface FreeTimeReason {
  readonly code: ObstacleCode
  readonly spans: readonly FreeTimeSpan[]
}

/** Ami miatt az oktató ideje nem látszik üresnek: ezekre az időkre nem kell magyarázat. */
const NOT_FREE: ReadonlySet<ObstacleCode> = new Set(['past', 'window', 'blocked', 'instructorBusy', 'instructorUnavailable'])

/**
 * Az oktató szabad idejébe eső kezdések, amelyek egyik géppel (teremmel) sem tiszták, okonként; a legtöbb kezdést érintő ok
 * elöl. Egy kezdésnél a legkevesebb akadályú gépek okai számítanak. Ha a félórás rácson nincs ilyen kezdés, a motor rácson
 * kívüli kezdései számítanak (egy szűk résbe csak azokkal fér be a foglalás). Üres lista: ilyen kezdés nincs.
 */
export function explainFreeTimes(grid: Pick<SlotGrid, 'candidates' | 'offGrid' | 'stepMinutes'>): FreeTimeReason[] {
  const onGrid = reasonsOf(grid.candidates, grid.stepMinutes)
  return onGrid.length > 0 ? onGrid : reasonsOf(grid.offGrid, grid.stepMinutes)
}

function reasonsOf(all: readonly SlotCandidate[], stepMinutes: number): FreeTimeReason[] {
  const starts = new Map<string, SlotCandidate[]>()
  for (const c of all) {
    if (c.obstacles.some((o) => NOT_FREE.has(o))) continue
    const key = `${c.date}|${String(c.minutes).padStart(4, '0')}`
    starts.set(key, [...(starts.get(key) ?? []), c])
  }
  const reasons = new Map<ObstacleCode, { starts: number; spans: FreeTimeSpan[] }>()
  for (const [, candidates] of [...starts].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const { date, minutes } = candidates[0]!
    const fewest = Math.min(...candidates.map((c) => c.obstacles.length))
    for (const code of new Set(candidates.filter((c) => fewest > 0 && c.obstacles.length === fewest).flatMap((c) => c.obstacles))) {
      const reason = reasons.get(code) ?? { starts: 0, spans: [] }
      reason.starts++
      const last = reason.spans.at(-1)
      if (last && last.date === date && minutes - last.toMinutes <= stepMinutes) reason.spans[reason.spans.length - 1] = { ...last, toMinutes: minutes }
      else reason.spans.push({ date, fromMinutes: minutes, toMinutes: minutes })
      reasons.set(code, reason)
    }
  }
  return [...reasons].sort(([a, x], [b, y]) => y.starts - x.starts || (a < b ? -1 : 1)).map(([code, { spans }]) => ({ code, spans }))
}
