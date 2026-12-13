/** Lapozási változók, amelyeket a kliens tölt ki. */
export interface PageVariables extends Record<string, unknown> {
  first?: number
  after?: string | null
}

export const PAGE_INFO = 'pageInfo { hasNextPage endCursor }'

/**
 * Több felhasználó egy kérésben (HJ-086): rögzített számú hely (`u0`, `u1` …), mindegyikhez egy azonosító (`$id0`) és
 * egy kapcsoló (`$has0`). A szöveg így állandó marad, a kikapcsolt hely nem számít bele az összetettségbe.
 */
const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i)
export const slotVariables = (n: number): string => range(n).map((i) => `$id${i}: String, $has${i}: Boolean!`).join(', ')
export const slots = (n: number, selection: string): string => range(n).map((i) => `u${i}: user(id: $id${i}) @include(if: $has${i}) { ${selection} }`).join('\n      ')
export const slotValues = (n: number, ids: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(range(n).flatMap((i) => [[`id${i}`, ids[i] ?? null], [`has${i}`, ids[i] !== undefined]]))
