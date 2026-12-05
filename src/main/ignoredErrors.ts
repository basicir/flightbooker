/**
 * Szándékosan elnyelt hibák (refaktor-terv 6.4; a 6.1 besorolásában „szándékos, nyomtalan”). Ahol a főfolyamat egy hibát
 * tudatosan figyelmen kívül hagy, ezen a segéden át teszi, megnevezett okkal: így a helyek kereshetők
 * (`grep -rn "ignored\|ignoreError" src/main`), és az ok a kódban áll. A `src/main` alatt a paraméter nélküli
 * `.catch(() => …)` tilos (ESLint), a csendes hibák (HJ-bejegyzés) kivételével, amelyek a javításukig jelölten maradnak.
 *
 * A segéd a hibával most semmit nem csinál: a viselkedés ugyanaz, mint a régi `catch {}` és `.catch(() => …)` esetén, és az
 * ütemezés is (a `.catch(ignored(…))` ugyanannyi mikrotaszk alatt teljesül, mint a `.catch(() => undefined)`). Naplózás vagy
 * számlálás később ide köthető – személyes adat és titok akkor sem kerülhet a naplóba (ALP-06).
 */

/**
 * Miért nem baj, ha a hiba elnyelődik:
 * - `cache`: gyorsítótár olvasása, írása vagy ritkítása; a hibája legfeljebb teljes letöltést vagy üres indulást okoz;
 * - `cleanup`: takarítás vagy leállítás (ideiglenes fájl, megszakított letöltés, karantén-jelölés, OCR munkaszál); a fő
 *   művelet eredménye nem függ tőle;
 * - `fallback`: hiányzó vagy olvashatatlan fájl, érték helyett a dokumentált alapérték (a hívó leírja, melyik);
 * - `notBlocking`: egy másik művelet hibája ezt nem akadályozhatja (sorba állítás, bezárás előtti mentés).
 */
export type IgnoreReason = 'cache' | 'cleanup' | 'fallback' | 'notBlocking'

/** Egy szándékosan elnyelt hiba; `try … catch (error)` blokkban, ahol a `catch` ág ezután a saját alapértékét adja. */
export function ignoreError(_reason: IgnoreReason, _error: unknown): void {
  // Szándékosan üres (lásd a modul leírását).
}

/** `.catch(ignored('cache'))`: a hiba helyett `undefined`. */
export function ignored(reason: IgnoreReason): (error: unknown) => undefined {
  return (error) => {
    ignoreError(reason, error)
    return undefined
  }
}

/** `.catch(ignoredAs('fallback', () => null))`: a hiba helyett a megadott alapérték. */
export function ignoredAs<T>(reason: IgnoreReason, fallback: () => T): (error: unknown) => T {
  return (error) => {
    ignoreError(reason, error)
    return fallback()
  }
}
