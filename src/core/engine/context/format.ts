import type { LocalDate } from '../../model/time'

/** Órák magyar tizedesvesszővel, egy tizedesre („1,5”, „2”); a gépórák így szerepelnek a beállításokban is. */
export function hoursText(hours: number): string {
  const rounded = Math.round(hours * 10) / 10
  return String(Object.is(rounded, -0) ? 0 : rounded).replace('.', ',')
}

/** „11.11.” alakú rövid dátum. */
export function shortDate(date: LocalDate): string {
  return `${date.slice(5).replace('-', '.')}.`
}
