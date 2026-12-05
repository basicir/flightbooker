/**
 * A motor befagyasztott másolata (refaktor-terv 3.0, git-címke: `motor-elotte`) az árnyékfutáshoz.
 *
 * A `plan.ts`, `bookingLink.ts`, `context.ts`, `scoring.ts`, `teams.ts` és `maintenance.ts` a
 * `src/core/engine/` változatlan másolata a 3. fázis kezdetén. A Foglalástervező DEV minden tervezés
 * után ezzel is lefuttatja a tervet, és összeveti az átalakított motor eredményével: így a valódi
 * heteken is kiderül, ha a refaktor megváltoztatta a viselkedést.
 *
 * - Csak a DEV-be kerül: kizárólag a `src/renderer/src/shadow/shadowWorker.ts` importálhatja (ESLint),
 *   az pedig csak a `@dev-tools/shadow` aliason át van bekötve.
 * - Átalakítani tilos. Ha a 3–4. fázis alatt viselkedés-commit kell, ugyanaz a javítás ide is bekerül
 *   (a `tests/core/engineLegacy/legacy.test.ts` ezt kikényszeríti).
 * - A 4. fázis végén a mappa törlődik. A közös modulok (`model/`, `limits/`, `draft/` …) nincsenek
 *   lemásolva: azokat a refaktor nem alakítja át, és egy javításuk mindkét motorra egyformán hat.
 * - A másolt fájlok néhány exportját itt senki nem használja (az eredeti más modulnak exportálja).
 */
export { plan as planLegacy } from './plan'
