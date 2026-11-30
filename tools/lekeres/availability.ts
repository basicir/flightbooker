import type { LocalDate } from '../../src/core/model/time'
import { WEEKDAY_LABELS } from '../../src/core/model/time'
import { addDays, localParts, localToMs, toMs } from '../../src/core/time/zoned'

/**
 * A lekérdező eszköz ráérés-összefoglalója (tiszta függvények, tesztelhető). Ugyanazt a szabályt
 * mutatja, amellyel a motor egy időpontot megítél (`PlanningContext`, ráérés):
 * - ami „nem elérhető” bejegyzéssel átfed, az nem tiszta;
 * - ha a héten van legalább egy „ráér” bejegyzés, minden azon kívüli időpont „ráérésen kívül”
 *   (szintén nem tiszta); az érintkező és átfedő ráérések egy sávnak számítanak;
 * - ha nincs „ráér” bejegyzés, csak a „nem elérhető” sávok számítanak.
 */

export interface AvailabilityEntry {
  readonly start: string
  readonly end: string
  readonly unavailable: boolean
}

type Span = readonly [number, number]

function merge(spans: readonly Span[]): Span[] {
  const sorted = [...spans].sort((a, b) => a[0] - b[0])
  const result: Array<[number, number]> = []
  for (const [s, e] of sorted) {
    const last = result[result.length - 1]
    if (last && s <= last[1]) last[1] = Math.max(last[1], e)
    else result.push([s, e])
  }
  return result
}

function subtract(spans: readonly Span[], cut: readonly Span[]): Span[] {
  let result: Span[] = [...spans]
  for (const [cs, ce] of cut) {
    result = result.flatMap(([s, e]): Span[] => {
      if (ce <= s || e <= cs) return [[s, e]]
      const parts: Span[] = []
      if (s < cs) parts.push([s, cs])
      if (ce < e) parts.push([ce, e])
      return parts
    })
  }
  return result
}

const clip = (spans: readonly Span[], from: number, to: number): Span[] =>
  spans.filter(([s, e]) => s < to && from < e).map(([s, e]): Span => [Math.max(s, from), Math.min(e, to)])

const hhmm = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

/** „kedd 12.01.” */
export function dayLabel(date: LocalDate): string {
  const p = localParts(localToMs(date, 12 * 60, 'UTC'), 'UTC')
  return `${WEEKDAY_LABELS[p.weekday]} ${date.slice(5).replace('-', '.')}.`
}

/** Időpont a hét napjával: „csütörtök 12.03. 10:00”. */
export function dateTimeLabel(ms: number, timeZone: string): string {
  const p = localParts(ms, timeZone)
  return `${dayLabel(p.date)} ${hhmm(p.minutes)}`
}

/** A nap egy sávjának szövege helyi időben („08:00–16:00”, a nap vége „24:00”). */
function spanText([s, e]: Span, dayStart: number, dayEnd: number, timeZone: string): string {
  const from = s <= dayStart ? 0 : localParts(s, timeZone).minutes
  const to = e >= dayEnd ? 24 * 60 : localParts(e, timeZone).minutes
  return `${hhmm(from)}–${hhmm(to)}`
}

/** A hét hétfője a megadott napból. */
export function mondayOf(date: LocalDate): LocalDate {
  const p = localParts(localToMs(date, 12 * 60, 'UTC'), 'UTC')
  const index = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].indexOf(p.weekday)
  return addDays(date, -index)
}

export interface AvailabilityReportInput {
  readonly entries: readonly AvailabilityEntry[]
  readonly weekStart: LocalDate
  readonly timeZone: string
}

/** A ráérés szöveges összefoglalója: a bejegyzések, majd naponta, mi számít tiszta időnek. */
export function availabilityReport(input: AvailabilityReportInput): string[] {
  const { timeZone, weekStart } = input
  const entries = [...input.entries].sort((a, b) => toMs(a.start) - toMs(b.start) || Number(a.unavailable) - Number(b.unavailable))
  const lines: string[] = []
  lines.push(`Ráérési bejegyzések a FlightLoggerben (${entries.length}):`)
  if (entries.length === 0) lines.push('  nincs')
  for (const e of entries) {
    lines.push(`  ${e.unavailable ? 'NEM ELÉRHETŐ' : 'ráér        '}  ${dateTimeLabel(toMs(e.start), timeZone)} – ${dateTimeLabel(toMs(e.end), timeZone)}`)
  }

  const available = merge(entries.filter((e) => !e.unavailable).map((e): Span => [toMs(e.start), toMs(e.end)]))
  const blocked = merge(entries.filter((e) => e.unavailable).map((e): Span => [toMs(e.start), toMs(e.end)]))
  lines.push('')
  lines.push('Naponta, ahogy a Foglalástervező látja (csak a ráérés; a munkaidő, a gép, az időjárás stb. külön számít):')
  lines.push(
    available.length > 0
      ? '  (Van „ráér” bejegyzés a héten, ezért minden más időpont „ráérésen kívül” számít, vagyis nem tiszta.)'
      : '  (Nincs „ráér” bejegyzés a héten, ezért csak a „nem elérhető” sávok akadályoznak.)',
  )
  for (let i = 0; i < 7; i++) {
    const date = addDays(weekStart, i)
    const dayStart = localToMs(date, 0, timeZone)
    const dayEnd = localToMs(addDays(date, 1), 0, timeZone)
    const base = available.length > 0 ? clip(available, dayStart, dayEnd) : [[dayStart, dayEnd] as Span]
    const usable = subtract(base, blocked)
    const blockedToday = clip(blocked, dayStart, dayEnd)
    const usableText =
      usable.length > 0 ? usable.map((s) => spanText(s, dayStart, dayEnd, timeZone)).join(', ') : base.length === 0 ? 'nincs (egész nap ráérésen kívül)' : 'nincs (nem elérhető)'
    const blockedText = blockedToday.length > 0 ? `   [nem elérhető: ${blockedToday.map((s) => spanText(s, dayStart, dayEnd, timeZone)).join(', ')}]` : ''
    lines.push(`  ${dayLabel(date).padEnd(17)} szabad: ${usableText}${blockedText}`)
  }
  return lines
}
