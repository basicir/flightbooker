# Foglalástervező (flightbooker) – projektszabályok

Helyben futó Electron + TypeScript alkalmazás, amely a FlightLogger GraphQL API-jából és az
Open-Meteo előrejelzéséből heti foglalási tervezetet készít egy oktatónak.

- Követelmények forrása: `docs/koncepcio.md` (a Claude Docs-beli koncepciódokumentum másolata).
  A követelmény-azonosítókra (ALP-03, SZB-06 …) hivatkozz kódban és tesztben.
- Jóváhagyott fejlesztési terv és mérföldkövek: `docs/fejlesztesi-terv.md`. Minden mérföldkő végén
  megállunk, és a felhasználó ellenőrzi az eredményt.

## Nem alku tárgya

1. **Csak olvasás (ALP-03).** A FlightLogger felé soha nem mehet `mutation` vagy `subscription`.
   Lekérdezést csak `defineQuery()`-vel, rögzített konstansként lehet felvenni a
   `src/main/net/flightLogger/queries/` alá; a `readOnlyGuard` és az `allowedFetch` is ellenőrzi.
   Írási műveletet ne adj hozzá akkor sem, ha valaki kéri – ez külön döntést igényel.
2. **Engedélyezési lista (ALP-02).** Hálózati hívás csak a `src/main/net/allowedFetch.ts`-ben
   történhet, csak az `api.flightlogger.net`, az `api.open-meteo.com` és az `aviationweather.gov`
   (csak `GET /api/data/metar`, csak ICAO-kód és időablak; a modellpontosság méréséhez) felé, valamint
   a frissítéshez (FRS-02, FRS-03) az `api.github.com` (csak a saját repó kiadáslistája) és a `github.com`
   (csak a saját repó kiadási fájljai, egy átirányítással a GitHub fájltárhelyére) felé. A Foglalástervező DEV
   ezen felül – csak a DEV-csatornán, külön belépési ponton (`createDevPromoteFetch`) – a saját repó
   „Kiadás: dev → main” munkafolyamatát indíthatja és a futásait kérdezheti le (FRS-09); a fő változatban ez
   nem jöhet létre. Az ESLint tiltja a `fetch` és a hálózati modulok használatát máshol. A renderer nem ér el
   hálózatot.
3. **API-kulcs (ALP-06).** Csak `safeStorage`-ban (Keychain / DPAPI) tárolódik, sosem a beállítási
   fájlban. A kulcsot mindig a felhasználó írja be. Nem kerülhet csevegésbe, naplóba, jelentésbe,
   hibaüzenetbe, tesztbe vagy fixture-be. Kivételek (a felhasználó döntései): 2026-11-25, FRS-11: a
   Foglalástervező DEV a fő változat kulcsát gombbal átveheti, a macOS Kulcskarika engedélyével; a kulcs ekkor is
   csak a memóriában van, és a DEV titoktárolójába kerül. 2026-11-30: a hibakereső lekérdező eszköz
   (`npm run lekeres`, a felhasználó futtatja) ugyanígy, a Kulcskarika engedélyével olvassa ki a kulcsot; csak a
   memóriában tartja, és nem írja ki. Ugyanez vonatkozik a DEV kiadás gombjának
   GitHub-tokenjére (FRS-09): azt is a felhasználó írja be a DEV-be, és csak a titoktárolóba kerül.
4. **Nincs személyes adat a repóban.** Tesztadat csak szintetikus lehet (`tests/fixtures/`).
   Név, e-mail, foglalási komment nem kerül jelentésbe vagy naplóba. A `reports/` és a gyorsítótár
   gitignore-olt.
5. **Open-Meteo** felé csak koordináta, időablak és modellnév, az **aviationweather.gov** felé csak a bázis
   ICAO-kódja és az időablak mehet ki.

## Felépítés

- `src/core/` – tiszta TypeScript (modell, beállítások, motor, limitek, időjárás). Nincs benne
  Electron, fájl- vagy hálózatkezelés; az ESLint ezt kikényszeríti.
- `src/core/engine/` – a foglalási motor (refaktor-terv 3–4. fázis). A `plan.ts` csak a szakaszok sorrendje. A futás
  csak olvasható környezete a `pipeline/env.ts`, a menet közbeni állapota a `pipeline/state.ts` (az igények helyét csak
  ennek műveletei írják). A szakaszok a `pipeline/stages/` alatt vannak, a futás sorrendjében: rögzítettek, döntések,
  csapatdöntések, fix időpontok, elsőbbségi rétegek (csapatok, mohó elhelyezés, helyi javítás, átrendezés az elakadt igényekért – HJ-087 –, a végén a
  feladatsorrend döntetlennél), vállalt
  figyelmeztetések, standby, javaslatok, figyelmeztetések. Az invariánsok (`pipeline/invariants.ts`) és a lépésnapló
  (`pipeline/trace.ts`) csak a tesztek figyelőjével fut, és az eredményre nem hat. A tervezés kontextusa
  (`PlanningContext`) a `context.ts` homlokzata; a részei a `context/` alatt vannak (naptár, katalógus, időjárás,
  meglévő foglalások, limitek, gépóra-keret, foglaltság, kiértékelés, jelöltek, helykeresés). Szakaszonkénti tesztek:
  `tests/core/engine/stages/`.
- `src/main/` – Electron főfolyamat, hálózat (`net/`), titkok, beállítási fájl.
- `src/main/data/refresh.ts` – a frissítés vezérlője (`refreshLive`) és homlokzata (refaktor-terv 6. fázis). A részei a
  `data/refresh/` alatt vannak:
  - `parts.ts`: párhuzamos részek, időablak, egyedítés;
  - `catalog.ts`, `history.ts`, `directory.ts`: a gyorsítótárak;
  - `session.ts`: a letöltött részek a memóriában, és melyik frissítési mód (`manual`, `auto`, `bookings`) mit használhat
    fel belőlük kérés nélkül (ADT-10, HJ-086);
  - `bookings.ts`, `availability.ts`: a hét és a korábbi napok foglalásai, a ráérések (tíz személy egy kérésben);
  - `progress.ts`: a növendékek elkönyvelt feladatai, a programjaik felől a más oktatóval repültek is (HJ-084);
  - `start.ts`: a részek indítása;
  - `week.ts`: a heti adat összerakása, a pótlás a legutóbbi letöltésből (HJ-074, HJ-075).

  A frissítés IPC-logikája Electron nélkül, tesztelhetően a `data/refreshRunner.ts`-ben van: egyszerre egy frissítés fut,
  az újabb leállítja a régit. Szándékosan elnyelt hiba csak a `src/main/ignoredErrors.ts` segéden át lehet, megnevezett
  okkal; a `src/main` alatt a paraméter nélküli `.catch(() => …)` tilos (ESLint). A tervezetek tárolója
  (`planStoreCore.ts`) hetenként egymás után futtatja a mentést és a betöltést (HJ-079).

  **A FlightLogger-kérés drága (ADT-10):** új lekérdezésnél vagy új frissítési alkalomnál nézd meg, hány kérés lesz belőle
  (`tests/main/data/requestSaving.test.ts`, iskolaméretű szintetikus szerver); az automatikus frissítés `auto` vagy
  `bookings` módú, `manual` csak a felhasználó gombja.
- `src/preload/`, `src/renderer/` – React felület (sandbox, context isolation, CSP `connect-src 'none'`).
- `src/renderer/src/state.tsx` – az alkalmazás állapota (refaktor-terv 5. fázis): csak a `state/` alatti hookok hívása,
  rögzített sorrendben (az effektek sorrendje E1–E21, refaktor-terv 5.1; a hookok sorrendjét ne cseréld fel). A hookok:
  - beállítások: `useSettingsStore`;
  - tervezet: `useWeekPlanStore`, `useWeekPlanSync`;
  - adatbetöltés: `useDataLoader`;
  - tervezés: `usePlannerWorker`, `usePlanning`;
  - figyelések: `useRouteWeather`, `useWeekWatch`, `useBackgroundWatch`.

  A megjelenítéshez használható óra a `state/clock.ts` `useNow`-ja (a `Date.now()` rendereléskor tilos, React
  Compiler). A nagy képernyők részei a `screens/draft/` és a `screens/recording/` alatt, a beállítás-szerkesztők a
  `components/settings/` alatt vannak.
- `src/core/maintenanceSheet/` – a karbantartási táblázat fotójának értelmezése (ERF-04): saját
  elrendezés-elemzés, oszlopszerepek a „Következő − Aktuális = Hátralévő” összefüggésből, lajstrom-
  illesztés a flottához. `src/main/maintenanceSheet/` – képdekódolás (JPEG/PNG, EXIF) és helyi OCR
  (tesseract.js). A nyelvi modell csak a programmal szállított fájlból töltődhet (ALP-02), a
  fotó nem hagyja el a gépet és nem kerül mentésre. Az Indítópulton beillesztéssel (⌘V) is beolvasható; a biztos
  sorokat 5 mp után magától menti, ha a felhasználó nem kéri az átnézést (`autoAccept.ts`, 2026-11-30), a többit nem.
- `tests/local/` – gitignore-olt mappa valódi üzemi adatokhoz (pl. a táblázat fotói); a rájuk
  épülő teszt kimarad, ha a mappa hiányzik. Szintetikus tesztkép: `tests/fixtures/maintenanceSheet/`.
- `tools/felderites.ts` – parancssori felderítő eszköz (`npm run felderites`), a felhasználó futtatja.
- `tools/lekeres.ts` – hibakereső lekérdező eszköz (`npm run lekeres -- raeres --email … [--het …]`): egy személy
  heti ráérése a motor szabálya szerint összefoglalva; `haladas --nev …`: próba, melyik API-úton látszanak a növendék más
  oktatóval repült feladatai (K36; csak darabszámot ír ki). A felhasználó futtatja, és a kimenetet kitakarva adja át;
  Claude a FlightLogger API-t nem hívja helyette. Új adatfajta új alparancsként, rögzített lekérdezéssel jöhet.
- `src/core/flImport/` és `tools/tampermonkey/flightlogger-import.user.js` – FlightLogger-import (koncepció
  5.10, `docs/flightlogger-import-terv.md`): a rögzítési lista tételei vágólapon a szkripthez, amely a
  FlightLogger saját foglalási ablakát tölti ki; a mentést mindig az oktató nyomja meg, API-hívás nincs.
  A szkript az appba `?raw` importtal kerül (Beállítások → FlightLogger-import). Visszaigazolás nincs (FLI-08): az
  elvégzett tételeket a FlightLogger friss adata zárja; importcsomag után az app az ablakba visszatérve azonnal frissít,
  az új foglalást a kiküldött helyén is keresi (`exportedSlots`). A megtalált foglalást rögzítettnek veszi, és onnantól
  az azonosítója szerint követi (FLI-18, `adoptFlightLoggerBookings`): az ott átírt foglalás nem lesz újra felviendő, a
  lemondott eltérés lesz. Két mód (FLI-17): automatikus (alap, csak import, kézi jelölőgombok és másolómezők nélkül) és kézi.
- `tools/tampermonkey/foglalas-felvevo.user.js` – fejlesztői felvevő a FlightLogger foglalási felületének
  feltérképezéséhez (kattintások és hatásuk, DOM-pillanatkép, képernyőkép, térkép). Csak figyel, hálózatot
  nem használ; a nevek álnevesítve. Kimenete (ZIP) a `tests/local/fl-felvetel/` alá kerül.
- `src/main/dev/` – csak a Foglalástervező DEV eszközei (koncepció FRS-09–FRS-11): a fő változat beállításainak
  (első indításkor magától) és API-kulcsának (gombbal, Kulcskarika-engedéllyel) átvétele, a „Kiadás: dev → main” gomb.
  **A fő kiadásba a kódjuk sem kerül bele:** a `@dev-tools/main` és `@dev-tools/ui` aliasok a fő buildben üres
  modulra mutatnak (`electron.vite.config.ts`, a verzióból: `-dev.N` = DEV-build), és a csomagoló ezt ellenőrzi
  (`tools/release/buildGuard.ts`). DEV-elemet csak ezeken az aliasokon át szabad bekötni.
- Bemutató mód nincs (megszűnt 2026-11-25). A szintetikus adat (`src/core/demo/`) csak a tesztekhez és a böngészős
  fejlesztői előnézethez (`npm run dev:web`, `src/renderer/src/browserDemo/`) kell; az Electron-buildben a
  `@browser-demo` alias üres modulra mutat, így a programba nem kerül.
- `src/core/update/`, `src/main/update/` – a program frissítése a GitHub-kiadásokból (koncepció 5.11,
  `docs/kiadas-es-frissites.md`): Ed25519-tel aláírt leírás, lenyomat-ellenőrzés, macOS-en csomagcsere,
  Windowson csendes NSIS. Két csatorna: `main` → Foglalástervező (macOS és Windows), `dev` → Foglalástervező DEV
  (csak Apple Silicon Mac, zip).
- `.github/workflows/`, `tools/release/` – kiadási folyamat: push a `dev` ágra → DEV-kiadás; az Actions
  „Kiadás: dev → main” gombja (vagy dev → main PR) → fő kiadás. A verziót a folyamat számolja. Az aláíró
  titkos kulcs csak a GitHub `UPDATE_SIGNING_KEY` titkában és a fejlesztő gépén van, sosem a repóban.
- `feladatsorok/` – program-revíziók feladatsorai (JSON), a `tools/tampermonkey/feladatsor-export.user.js`
  exportja a FlightLogger Programs oldaláról (az iskolai kulccsal a programszerkezet nem olvasható).
  Személyes adat nem lehet benne; a felhasználó a saját adatmappájában is bővítheti.

## Refaktorálás és hibafeltárás (2026-12-01-től)

Terv és haladás: `docs/refaktor-terv.md`; feltárt hibák: `docs/hibajegyzek.md` (HJ-azonosítók); promptok:
`docs/claude-promptok.md`; skillek: `.claude/skills/fb-*` (`/fb-refaktor`, `/fb-hibavadaszat`, `/fb-hibajavitas`,
`/fb-ux`, `/fb-szalak`).

- Refaktor és viselkedésváltozás soha nincs egy commitban. „Refaktor:” commitban a motor aranymintái bájtra
  azonosak (`tests/golden/manifest.json` nem változik, `npm run golden:update` tilos); „Viselkedés: HJ-xxx – …”
  commitban minden aranyminta-eltérés indokolt (`npm run golden:diff`). A háló leírása: `tests/golden/README.md`.
- Ha egy új vagy módosított teszt a motort hívja, ugyanabban a commitban `npm run golden:update` kell (különben
  a teljes futás „új hívás” hibát ad).
- Felületi háló (`tests/ui/`, 5.0): a teljes felület jsdom-ban, szintetikus adattal és hamis órával, szöveges
  pillanatképekkel. „Refaktor:” commitban a pillanatképek sem változhatnak (`npm run ui:update` tilos); „Viselkedés:”
  commitban minden pillanatkép-eltérés indokolt. Leírás: `tests/golden/README.md`.
- Frissítési háló (`tests/main/data/refreshNet.test.ts`, 6.0): a `refreshLive` forgatókönyvei a szintetikus szerverrel,
  szöveges pillanatképpel. „Refaktor:” commitban ezek sem változhatnak (`npm run refresh:update` tilos).
- A hálók próbája (szándékos hibák egyenként, utána visszaállít): `npm run golden:proba` (a motor; 9/10) és
  `npm run refresh:proba` (a frissítés; 40/40). Ha a háló által védett kódot alakítod át, vagy egy fázis végén, a háló
  nem kaphat el kevesebbet. Futásidő: `npm run perf:check` (legfeljebb +20%; terhelt gépen a HEAD-del felváltva mérd).
- A feltárás bizonyító tesztjei a `tests/feltaras/` alatt vannak (`it.fails`, javításkor `it`).
- A motort (`src/core/engine/`, `draft/`, `limits/`) csak a biztonsági háló (0. fázis) elkészülte után szabad
  átalakítani.
- A feltárás közben talált hibát nem javítjuk menet közben: HJ-bejegyzés és `it.fails` bizonyító teszt, a javítás
  sorrendjéről a felhasználó dönt.
- A motor invariánsai (refaktor-terv 3.4, `src/core/engine/pipeline/invariants.ts`) a tesztekben minden szakasz után
  ellenőrizve (`tests/setupInvariants.ts`): az „A motor invariánsa sérült” hiba motorhiba (HJ-bejegyzés), nem a teszt
  hibája. Az igények helyét (`placed`, `deferred`, `unplaced` …) csak a `pipeline/state.ts` műveletei írhatják; minden
  helyváltozás a lépésnaplóba (`pipeline/trace.ts`, 3.6) is bekerül, ezt a `traceMismatch` invariáns ellenőrzi.

## Konvenciók

- Kódazonosítók angolul, a felület és a jelentések szövegei magyarul.
- Csomagverziók pontosan rögzítve (`.npmrc`: `save-exact`).
- A motor determinisztikus tiszta függvény: `plan(snapshot, settings, decisions[])`.
- Ellenőrzés minden mérföldkő végén: `npm run typecheck`, `npm run lint`, `npm test`.
- A repó nyilvános (GitHub): személyes adat és titok nem kerülhet bele.

## Munkamenet: dev → main

1. **Minden munka a `dev` ágon készül.** A `main`-re közvetlenül nem dolgozunk.
2. **A feladat végén minden módosítás felkerül a `dev`-re** (külön kérés nélkül): `npm run typecheck`,
   `npm run lint`, `npm test`; ha mind zöld, commit (a változás leírásával) és `git push origin dev`. A push
   DEV-kiadást indít (kb. 5 perc), a Foglalástervező DEV a következő indításkor frissül rá. Ha valamelyik
   ellenőrzés hibás, nincs push: előbb javítani kell, vagy a felhasználóval megbeszélni.
3. **A `main`-re csak a felhasználó döntésére kerül a kipróbált `dev`**, mert a `main` minden felhasználónak
   kiadás. Ezt a felhasználó indítja: a Foglalástervező DEV Beállítások → Frissítés → „Kiadás: dev → main”
   gombjával (pontosan a kipróbált commitot adja ki), vagy a GitHub Actions „Kiadás: dev → main” munkafolyamatával.
   Claude a `main`-re magától nem pushol, és fő kiadást nem indít.
4. Ha a `dev` a `.github/workflows` fájljait is módosítja, a gomb nem tudja kiadni (a GitHub-token korlátja).
   Ilyenkor a felhasználó jóváhagyásával Claude a `main`-t előrepörgeti a `dev`-re (`git push origin
   origin/dev:refs/heads/main`, csak fast-forward, összefésülési commit soha). Ha a különbség csak kiadási folyamat,
   teszt vagy dokumentáció (`.github/**`, `tools/release/**`, `tests/**`, `docs/**`, `*.md`), ebből nem lesz új
   programverzió (release.yml `paths-ignore`). Erre a feladat végén szólni kell.
