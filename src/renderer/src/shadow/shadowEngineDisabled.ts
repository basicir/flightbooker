import type * as Real from './shadowEngine'

/**
 * A fő kiadás buildjében a `@dev-tools/shadow` alias ide mutat (electron.vite.config.ts): árnyékfutás
 * nincs, így az árnyékszál és a befagyasztott motor (refaktor-terv 3.0) a fő változatba bele sem kerül.
 */
export const shadowCheck: typeof Real.shadowCheck = () => undefined
