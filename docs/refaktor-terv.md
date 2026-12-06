# Refaktorálás és hibafeltárás – munkaterv

Indult: 2026-12-01. A cél, hogy a Foglalástervező profi szintre kerüljön: a foglalási motor átlátható
lépéssorként (pipeline) működjön, a rejtett hibák, a befejezetlen részek és a felület gyenge pontjai
előkerüljenek és javuljanak, **funkcióvesztés nélkül, és úgy, hogy a program közben egyszer se romoljon el.**

Kapcsolódó fájlok:

- `docs/hibajegyzek.md` – a feltárt hibák, elvarratlan szálak és UX-problémák nyilvántartása (HJ-azonosítók).
- `docs/claude-promptok.md` – kész promptok és sablonok a munkához (hogyan írd le Claude-nak, mit szeretnél).
- `.claude/skills/fb-*` – a projekt saját skilljei (`/fb-refaktor`, `/fb-hibavadaszat`, `/fb-hibajavitas`,
  `/fb-ux`, `/fb-szalak`).

## Kiinduló állapot (felmérés, 2026-12-01)

- **Tesztek:** 84 tesztfájl, 912 teszt, mind zöld, kb. 24 mp. Van tulajdonságteszt (véletlen hetek, kizáró
  feltételek), aranyteszt a pontozásra és sok forgatókönyv-teszt.
- **Ami hiányzik a biztonságos refaktorhoz:** nincs „aranyminta” (golden master) a motor **teljes kimenetére**.
  Ha egy átalakítás miatt a motor más helyet választ egy igénynek, de kizáró feltételt nem sért, ma valószínűleg
  egyetlen teszt sem bukik el. Ez az első pótolandó dolog.
- **A motor szerkezete:** a `plan()` (`src/core/engine/plan.ts:144`) egyetlen, kb. 1080 soros függvény, kb. 15
  közös, menet közben módosuló gyűjteménnyel (`placed`, `deferred`, `dilemmas`, `unplaced` …) és kb. 30 belső
  segédfüggvénnyel, amelyek ezeket a gyűjteményeket közvetlenül írják. A lépései (0–5.) kommentben már meg vannak
  jelölve, csak nincsenek szétválasztva. A `PlanningContext` (`src/core/engine/context.ts`) 1646 soros osztály.
- **A motort sok helyről, sokszor hívják:** `autoResolveDecisions`, `trialPlan`, `findOpenings`, `explore`, a
  `weekPlan`, és a felületen a `planWorker`. Ezért a futásidő is számít.
- **Nagy felületi fájlok:** `RecordingList.tsx` (1216 sor), `settingsEditors.tsx` (1065), `DraftView.tsx` (921),
  `state.tsx` (796).
- **Követelmény-nyomkövetés** (`bash .claude/skills/fb-szalak/kovetes.sh`): a `docs/*.md` követelménytábláiban
  143 azonosító van (132 MVP). 18-ra sem a kód, sem a teszt nem hivatkozik (ebből 11 MVP, 4 „Később/Elvetve”,
  3 „2. kör”), további 5 MVP-re csak teszt hivatkozik, 31-re pedig van kód, de nincs teszt. Ezek egy része csak
  jelöletlen, más része valódi hiány – az 1. fázis dönti el.

## Aranyszabályok (a refaktor teljes ideje alatt)

1. **Refaktor és viselkedésváltozás soha nincs egy commitban.**
   - *Refaktor-commit* („Refaktor: …”): a motor aranymintái **bájtra azonosak** maradnak (`tests/golden/manifest.json`
     nem változik); `npm run golden:update` tilos.
   - *Viselkedés-commit* („Viselkedés: HJ-xxx – …”): hibajavítás vagy szándékos változás; minden aranyminta-eltérést
     egyenként meg kell indokolni a commit leírásában.
2. **Előbb háló, aztán vágás.** A motort csak a 0. fázis (biztonsági háló) elkészülte után szabad átalakítani.
3. **Kis lépések.** Egy lépés lehetőleg legfeljebb kb. 300 módosított sor, a végén `npm run typecheck`,
   `npm run lint`, `npm test` zöld, és saját commitja van. Ha egy lépés piros lesz, és az oka nem nyilvánvaló:
   visszaállítás, és kisebb lépés.
4. **A hibát előbb teszt bizonyítja**, csak utána jön a javítás.
5. **Nincs funkcióvesztés.** A követelmény-azonosítók listája az ellenőrzőlista: ami előtte le volt fedve, az utána
   is le van fedve (a `kovetes.sh` kimenete nem romolhat).
6. **Mérföldkő végén megállunk** (CLAUDE.md): a felhasználó a Foglalástervező DEV-ben kipróbálja; a `main`-re csak az
   ő döntésével kerül.
7. **Futásidő-keret:** az átalakított motor legfeljebb 20%-kal lehet lassabb a kiindulásnál (mérőteszt).
8. A projekt alapszabályai változatlanok: csak olvasás (ALP-03), engedélyezési lista (ALP-02), API-kulcs (ALP-06),
   nincs személyes adat a repóban – az aranyminták **csak szintetikus** hetekből készülnek.

## Fázisok

### 0. Biztonsági háló – kész (2026-12-01)

A háló leírása és parancsai: `tests/golden/README.md`. Az eredeti terv (kb. 300 hét teljes kimenete JSON-fájlokban)
helyett **hívásnapló-aranyminta** készült. Egy terv kimenete kb. 13 KB, így a teljes kimenetek több MB-ot tennének
ki a repóban. A hívásnapló viszont a teljes meglévő tesztsort is a hálóba fogja.

- **0.1 Hívásnapló-aranyminta** (`tests/golden/`): a teljes tesztsor minden legkülső motorhívásának bemenet →
  kimenet lenyomata a `manifest.json`-ban (1434 hívás, 28 tesztfájl, kb. 50 KB). Eltérő kimenet esetén a
  teszt elbukik; `npm run golden:diff` mezőnként mutatja, mi változott (`útvonal: régi → új`). Frissítés csak
  viselkedés-változásnál: `npm run golden:update`.
- **0.2 A motorra épülők** ugyanígy a hálóban vannak: `autoResolveDecisions`, `trialPlan`, `findOpenings` (a próbaterveivel),
  `watchWeek`, `watchCapacity`, a `draft/weekPlan` függvényei, a `flImport/importBookings` és a `checkLimitsWith`.
- **0.3 Determinizmus** (`tests/core/engine/determinism.test.ts`): ugyanarra a bemenetre ugyanaz a kimenet (a háló
  minden hívásnál ellenőrzi); az igények, az időjárás-órák, a rögzítések és a jelölések sorrendje nem számít; a
  növendékek beállítási sorrendje csak a figyelmeztetések sorrendjét változtatja. **Talált hiba:** a FlightLogger-
  foglalások sorrendje a párosítást megváltoztathatja (**HJ-001**). Közben előkerült a nyelvfüggő rendezés is
  (**HJ-002**).
- **0.4 Lefedettség és gazdag hetek** (`tests/fixtures/randomWorld.ts` `richWorld`, `tests/core/engine/worlds.test.ts`):
  48 véletlen hét, csapatokkal, fix és preferált időpontokkal, elsőbbséggel, éjszakai repüléssel, határeset- és
  zivatar-idővel, ráéréssel, rögzített, áthelyezendő, lemondandó és kiküldött foglalásokkal. Mindegyik négy döntési
  úton fut: döntés nélkül, „döntse el a rendszer”, ellenkező és elavult döntésekkel, újratervezéssel és hét közbeni
  figyeléssel. Mellettük célzott határesetek vannak. A `src/core` lefedettsége: utasítások 94,6% → 95,4%, ágak
  86,3% → 87,8%. A motorban le nem futó ágak (előtte → utána): `plan.ts` 111 → 69, `context.ts` 72 → 51,
  `weekWatch.ts` 68 → 62, `teams.ts` 33 → 30, `bookingLink.ts` 11, `draft/weekPlan.ts` 49, `openings.ts` 17,
  `limits/evaluate.ts` 14. A maradék nagy része védekező ág (`?? p.evaluation`, `if (!e) continue`). Az 1. fázis
  dönti el róluk, hogy elérhetetlenek (halott kód) vagy hiányzó teszthelyzetek.
- **0.5 Futásidő-keret** (`npm run perf:check`, `tests/golden/perf-baseline.json`): 24 gazdag hét medián ideje
  4,8 mp ezen a gépen (kb. 200 ms tervenként). A refaktor után legfeljebb 20%-kal lehet több.
- **0.6 A háló próbája** (`npm run golden:proba`): 10 szándékos motorhiba (tűrés, sorrend, konstans, súly,
  egyenlőségi döntés). A meglévő tesztek 2-t kaptak el, a háló **9-et**. Ismert hiány: az egyenlő súlyú kizáró
  kódok közti választást (`HARD_CODE_SEVERITY` döntetlen) egyik teszthelyzet sem éri el; ezt az 1. fázis vizsgálja.
  Kiinduló címke: `refaktor-alap`.

### 1. Feltárás (kódot nem javít, csak bizonyít és jegyez)

Sorrend a kockázat szerint:

1. motor: `plan.ts`, `context.ts`, `bookingLink.ts`, `teams.ts`, `weekWatch.ts`, `openings.ts`, `explore.ts`
2. limitek: `src/core/limits/`, karbantartás: `engine/maintenance.ts`
3. tervezet: `src/core/draft/` (`weekPlan.ts`, `paidTime.ts`)
4. FlightLogger-import: `src/core/flImport/`, a Tampermonkey-szkript
5. adatfrissítés: `src/main/data/refresh.ts`, `mapping.ts`
6. felület: `state.tsx`, `planWorker.ts`, `planner.ts`, a képernyők

Eszközök: `/fb-hibavadaszat <terület>`, `/fb-szalak`, `/fb-ux`. Minden megerősített hiba bizonyító tesztet kap
`it.fails('HJ-xxx: …')` formában (a tesztsor zöld marad, amíg a hiba él; javításkor `it`-re vált).

Állapot (2026-12-02): nyolc terület kódátnézése és a követelmény-nyomkövetés kész, a leletek a `docs/hibajegyzek.md`-ben
(áttekintő táblázat, javasolt fázissal), a bizonyító tesztek a `tests/feltaras/` alatt (40 `it.fails`). Hátra van a felület
bejárása a böngészős előnézetben (`/fb-ux`).

Kész, ha: minden terület át van nézve, a hibajegyzék súlyosság szerint rendezett. **Mérföldkő:** a felhasználó
eldönti, mi javuljon a refaktor előtt (S1), mi utána, és mi nem.

### 2. A súlyos hibák javítása (S1, esetleg S2)

`/fb-hibajavitas HJ-xxx`, hibánként egy viselkedés-commit, az aranyminta-eltérések indoklásával.
Ami a refaktort nem zavarja, az ráér a 3. fázis után (átalakított kódban könnyebb javítani). **Mérföldkő.**

### 3. A motor pipeline-ná alakítása

Célszerkezet:

```
src/core/engine/
  plan.ts                     plan(input) – csak a lépések sorrendje (kb. 100 sor)
  pipeline/
    env.ts                    PlanEnv: csak olvasható környezet (ctx, settings, requests, byId,
                              csapatok, küszöbök, FlightLogger-párosítás)
    state.ts                  PlanState: a menet közbeni állapot egy helyen, ellenőrzött műveletekkel
                              (commit, defer, unplace, addDilemma …) és invariánsokkal
    helpers.ts                env-függő segédfüggvények (label, callSign, thresholdFor, bestOf …)
    stages/
      recorded.ts             0. FlightLoggerben már meglévő igények (9.6, H02)
      decisions.ts            1. oktatói döntések (TRV-06, TRV-12)
      teamDecisions.ts        1b. csapatdöntések (KBR-07)
      fixedTimes.ts           2. fix időpontok ütközése (9.1)
      tiers.ts                2b–3. elsőbbségi rétegek: csapatok → mohó elhelyezés → helyi javítás →
                              ismétlő kör (ELS-02, 7.1)
      acceptedWarnings.ts     vállalt figyelmeztetéses helyek (LIM-02, 8.4)
      standby.ts              4. standby elmélet (SZB-15)
      proposals.ts            5. javaslatok, áthelyezések
      warnings.ts             általános figyelmeztetések (NOV-08, ERF-05, A6, A10)
      assemble.ts             PlanResult összeállítása
```

Lépések (mindegyik külön refaktor-commit, az aranyminták végig azonosak; az árnyékfutás végig egyezik):

- **3.0 Árnyékfutás a DEV-ben** (eldöntve 2026-12-01, a 3.1 előtt készül el). Az aranyminta csak szintetikus
  heteket lát; az árnyékfutás a valódi heteken igazolja ugyanezt, úgy, hogy valódi adat nem kerül sem a repóba,
  sem a csevegésbe.
  - A 3. fázis kezdetén (a 2. fázis javításai után) a motor befagyasztott másolata `planLegacy` néven megmarad,
    git-címke: `motor-elotte`. Csak a `@dev-tools/shadow` aliason át van bekötve (a háttérszál nem töltheti be
    a `@dev-tools/ui` felületi modulját), így a fő kiadásba nem kerül (a `tools/release/buildGuard.ts` ellenőrzi).
  - A Foglalástervező DEV minden tervezés után, a felületet nem akasztva, lefuttatja a régi motort is, és
    összeveti a két eredményt. A DEV-jelvény: „Árnyékmotor: egyezik” vagy „N eltérés”; a részletek csak
    igényazonosítót és mezőnevet mutatnak, nevet, e-mailt, kommentet nem, és semmit nem naplóz.
  - Ha a 3–4. fázis alatt mégis viselkedés-commit kell, ugyanaz a javítás a befagyasztott másolatba is bekerül,
    különben az árnyékfutás hamis eltérést jelezne.
  - Eltérésnél a felhasználó szól; a hibát szintetikus hétként reprodukáljuk (`tests/fixtures/`), és az
    aranymintákba is felvesszük.
  - A 4. fázis végén (a `PlanningContext` szétbontása után) a másolat és a jelvény törlődik.
  - **Kész (2026-12-05):** a `src/core/engineLegacy/` a `plan`, `bookingLink`, `context`, `scoring`, `teams` és
    `maintenance` modul másolata (a közös `model/`, `limits/`, `draft/` nincs lemásolva: azokat a refaktor nem
    alakítja át). Az árnyékszál (`src/renderer/src/shadow/`) minden kész terv után külön szálon fut, futás közben
    csak a legutóbbi tervet veti össze; az összevető (`compare.ts`) csak útvonalat ad (mezőnév és igény-, csapat-
    vagy dilemma-azonosító). A jelvény az oldalsáv tetején: „Árnyékmotor: egyezik / N eltérés / hiba”; eltérésnél
    a részletek kinyithatók és kimásolhatók. A `tests/core/engineLegacy` 8 gazdag héten ellenőrzi, hogy a két
    motor azonos (így egy csak az egyikbe tett javítás kiderül); az ESLint csak az árnyékszálnak engedi az
    importot; a csomagolási őr a DEV-buildben megköveteli, a fő buildben tiltja az árnyékszálat.
- **3.1** `PlanEnv` és `PlanState` típus és létrehozó függvény; a `plan()` ezeken keresztül éri el a gyűjteményeket.
  Logika nem mozdul. **Kész (2026-12-05):** `pipeline/env.ts` (`createPlanEnv`: FlightLogger-párosítás, kontextus,
  rendezett igények, csapatok; ide költözött a `deferredRequestIds` és az `effectiveChanges`, a `plan.ts` továbbadja
  őket) és `pipeline/state.ts` (`createPlanState`: a lépések közös gyűjteményei, köztük a `Placed` típus). A
  `planOnce` a futás elején létrehozza mindkettőt, és a gyűjteményeket belőlük veszi; a szakaszok a 3.3-ban ugyanígy
  kapják meg őket.
- **3.2** A csak env-től függő segédfüggvények kiköltöznek a `helpers.ts`-be. **Kész (2026-12-05),** két commitban:
  3.2a – a tiszta segédfüggvények (`req`, `warningSeverity`, `bestOf`, `mildestOf`, `option`, `differences`,
  `orderDilemmas`, `standbyTimes` …) szó szerint; 3.2b – a környezettől függők (`label`, `slotLabel`, `callSign`,
  `explainNoSlot`, `thresholdFor`, `priorityOf`, `fixedSpan`, `placeTeam`, `finalEvaluation` …) a `PlanEnv`-et
  kapják első paraméterként. Az állapotot író belső függvények (`commit`, `noCleanSlot`, `evaluateAll`, `keepTeam` …)
  a 3.3-ban a szakaszaikkal együtt költöznek. A `plan.ts` 1374 sorról 1056 sorra fogyott.
- **3.3** A számozott szakaszok egyenként kiköltöznek a `stages/` alá, 0-tól 5-ig, szakaszonként egy commit.
  **Kész (2026-12-05),** 14 commitban (cd8750a … 93c878c), mindegyiknél bájtra azonos aranymintával. A szakaszok a
  `pipeline/stages/` alatt, a futás sorrendjében:
  - `recorded.ts` – 0. a FlightLoggerben már meglévő igények (`placeRecorded`);
  - `decisions.ts` – 1. oktatói döntések (`applyDecisions`), és a mohó kör után a vállalt figyelmeztetéses döntések
    (`placeAcceptedLater`, 3b.);
  - `teamDecisions.ts` – 1b. csapatdöntések; `fixedTimes.ts` – 2. fix időpontok ütközése;
  - `tiers.ts` – 2b–3. elsőbbségi rétegek (`placeByTiers`); rétegenként hívja: `teamPlacement.ts` (közös briefing
    csapatok, `placeTeamsOf`), `greedy.ts` (mohó kör, `placeGreedy`; a jelöltek értékelése, `evaluateAll`),
    `noSlot.ts` („nincs tiszta hely” dilemma, `noCleanSlot`), `localRepair.ts` (helyi javítás és ismétlő kör);
  - `standby.ts` – 4. standby döntések és ajánlások;
  - `proposals.ts` – 5. végleges értékelés, a szigorúan újranézendő döntések (HJ-008, HJ-055: korai visszatérés a
    `planOnce`-ban), javaslatok; `warnings.ts` – általános figyelmeztetések; `assemble.ts` – az eredmény.
  - A `commit` és a `keepTeam` a `state.ts`-be került. A 2b–3. rész (kb. 400 sor) a 250 soros keret miatt lett öt
    modul. A szakaszmodulok a `plan.ts`-ből értéket nem importálnak (a `vi.mock`-os aranyminta-háló miatt).
  - A `plan.ts` 1056 sorról 122 sorra fogyott, a `planOnce` csak a szakaszokat hívja sorban; a leghosszabb szakasz
    175 sor (`greedy.ts`). Futásidő a 3.2 végéhez (19b131c) képest felváltva mérve: 6,7–6,8 mp, illetve 7,4 mp, tehát
    nem lassult.
- **3.4** A `PlanState` műveletei őrzik az invariánsokat: egy igény pontosan egy helyen van (elhelyezett, halasztott,
  el nem helyezett, FlightLoggerben rögzített, zárolt). A tesztekben (és a DEV-buildben) minden szakasz után
  ellenőrizzük. **Kész (2026-12-05),** három commitban:
  - 3.4a (7102d96) – a helyek (`placed`, `deferred`, `unplaced`, `recordedIds`, `recordedInFlightLogger`) a szakaszok
    felé csak olvasható nézetek; írni a `state.ts` műveleteivel lehet (`commit`, `keepTeam`, `holdAccepted`,
    `movePlaced`, `withdraw`, `defer`, `markUnplaced`, `clearUnplaced`, `recordInFlightLogger`, `lockRecorded`), ezt
    a fordító kikényszeríti.
  - 3.4b (6253d4a) – `pipeline/invariants.ts`: egy igény legfeljebb egy helyen (a futás végén pontosan egyben), a
    helyeken csak a bemenet igényei, a `recordedIds` a zárolt és a FlightLoggerben rögzített igények halmaza, és az
    elhelyezések egyeznek a kontextuséval (a vállalt figyelmeztetéses döntés a 3b. lépésig csak lefoglalt). A
    `planOnce` minden szakasz után `checkStage`-et hív, amely csak figyelő mellett ellenőriz: a programban nincs
    figyelő. A tesztekben a `tests/setupInvariants.ts` kapcsolja be, sértésnél a motorhívás hibát dob. A teljes
    tesztsor 1522 motorhívásában (köztük a 48 gazdag hét) **sértés nincs**; szándékosan elrontott művelettel a háló
    azonnal jelez. A futásidő-mérés figyelő nélkül fut.
  - 3.4c (43bc988) – a Foglalástervező DEV árnyékszála az új motort is lefuttatja az ellenőrzéssel; sértésnél
    „Invariáns: N sértés” jelvény jelenik meg az oldalsávon (csak szakasz, szabály, azonosító).
  - Futásidő a 3.3 végéhez képest felváltva mérve: 6,7–6,8 mp, illetve 6,6–6,8 mp, tehát nem lassult.
- **3.5** Szakaszonkénti egységtesztek (most már külön is tesztelhetők). **Kész (2026-12-05),** a `tests/core/engine/stages/`
  alatt, 49 teszt három fájlban, a szakaszok sorrendjében:
  - `decisions.test.ts` (3.5a) – 0. a FlightLoggerben meglévő és a lezárt igények, 1. a döntések (kézi és automatikus
    elhelyezés, vállalt figyelmeztetés és 3b., a későbbi halasztás, a megdőlő döntések sorszámmal, elmúlt hely, rögzített
    igény), 1b. a csapatdöntések, 2. a fix időpontok ütközése;
  - `placement.test.ts` (3.5b) – a jelöltek értékelése, a mohó kör (verseny, azonos növendék, figyelmeztetéses hely), a
    „nincs tiszta hely” dilemma (csere, ELS-03), a helyi javítás és az ismétlő kör, a csapatok és a fix időpontok
    foglalása, az elsőbbségi rétegek;
  - `results.test.ts` (3.5c) – 4. a standby döntések és ajánlások, 5. a szigorúan újranézendő döntések és a javaslatok, az
    általános figyelmeztetések és az eredmény összeállítása.
  - A közös eszköz (`kit.ts`) a futás környezetét és állapotát maga hozza létre, a vizsgált szakasz előtti szakaszokat a
    `planOnce` sorrendjében futtatja (mindegyik után az invariánsokkal), és a vizsgáltat külön hívja. A `plan()`-t nem
    hívja, és a kontextus limit-ellenőrzése sem kerül az aranymintába (a napló osztálypéldány), így a manifest nem
    változott. A tesztek a viselkedést rögzítik: 13 szándékosan elrontott sorból (szakaszonként egy) mind a 13-at elkapják.
  - Feltárva: **HJ-071** (S2) – a kézi döntésű repülést a saját standby elmélete „ütközik a tervezett foglalással
    (növendék)” figyelmeztetéssel jelöli; `it.fails` a `results.test.ts`-ben, javítás nélkül.
- **3.6** (javaslat) Lépésnapló (`state.trace`): melyik szakasz mit döntött és miért – a felület „miért ide
  került?” magyarázatához és a hibakereséshez. Személyes adat nem kerül bele, csak azonosítók. **Kész (2026-12-05),**
  két commitban:
  - 3.6a (b8f5f39) – `pipeline/trace.ts`: az igények helyét író műveletek minden helyváltozást feljegyeznek (elhelyezve,
    csapattal, lefoglalva, áthelyezve, kivéve, halasztva, kimaradt, ismétlő körben elhelyezve, zárolva, FlightLoggerben),
    a döntővel (motor, oktató, automatikus), a döntés sorszámával, a dilemmával, a csapattal, a FlightLogger-foglalással és
    a hellyel. A `planOnce` szakaszvégi hívása (`endStage`) a bejegyzésekhez a szakasz nevét adja, és lefuttatja az
    invariáns-ellenőrzést; a futás végén a figyelő (`observeTrace`) kapja meg a naplót. Új invariáns (`traceMismatch`): a
    napló visszajátszva a jelenlegi helyeket adja – a teljes tesztsorban nincs sértés. A napló az eredménybe (`PlanResult`)
    nem kerül, az aranyminta azonos, a futásidő változatlan (felváltva 6,6 mp előtte és utána).
  - 3.6b (e4a3e8a) – a Foglalástervező DEV árnyékszála a lépésnaplót is elkéri; az oldalsávon a „Lépésnapló (N)” gomb kimásolja
    (szakasz, esemény, azonosítók, idő), hibabejelentéshez.
  - A felhasználói „miért ide került?” magyarázat nincs benne: ahhoz a naplónak az eredménybe kell kerülnie (új
    aranyminták), és felületi döntés kell róla – az 5. fázisban, a felhasználó döntésével.

Kész, ha: a `plan.ts` csak a lépések sorrendje, egy szakasz sem hosszabb kb. 250 sornál, az aranyminták azonosak,
a futásidő a kereten belül van. **Mérföldkő.**

### 4. A `PlanningContext` szétbontása

Előbb a meglévő osztály marad homlokzatnak, mögötte válnak külön a felelősségek: foglaltság és naptár (ki mikor
foglalt), kiértékelés (kizáró kódok, pontozás), limit-előrevetítés, időjárás és karbantartás, gyorsítótárak. Utána
a hívók egyenként átállnak. Aranyminták végig azonosak, az árnyékfutás végig egyezik. **Mérföldkő.**

A részek a `src/core/engine/context/` alá kerülnek. A homlokzat a `context.ts` marad (a mappában nincs `index.ts`),
így a hívók importja nem változik, a homlokzat metódusai a részekhez hívnak tovább. Egy rész csak azt kapja meg, amire
szüksége van (pillanatkép, beállítások, a többi rész), és a saját gyorsítótárát tartja. A kiindulás: `context.ts`,
1781 sor. Lépések, mindegyik külön refaktor-commit, bájtra azonos aranymintával:

- **4.1** Típusok és tiszta segédek. **Kész (2026-12-05):** `context/types.ts` (`Times`, `Placement`, `Evaluation`,
  `EvaluateOptions`, `EvaluationMode`, `PlanOptions` és a belső `Interval`), `context/hardCodes.ts` (`HARD_CODE_LABELS`,
  `HARD_CODE_SEVERITY`, `severityOf`, `acceptedLimitsOf`), `context/format.ts` (`hoursText`, `shortDate`). A `context.ts`
  továbbexportálja őket.
- **4.2** Naptár (`context/calendar.ts`): időzóna, „most”, a hét napjai, a rács, az időszövegek, a munkaidő-ablak, a
  tiltott időszak, a napkelte–napnyugta és a szürkület (a gyorsítótárukkal), a rács jelölt kezdőidői (`anchorsFor`).
  **Kész (2026-12-05):** `WeekCalendar`, a kontextus `calendar` mezője. A kontextus időmezői (`tz`, `nowMs`, `today`,
  `weekDays`, `horizonEnd`, `stepMinutes`) a naptárból jönnek, a `timeText`, `windowFor`, `blockedPeriodHit`, `duskOf` és
  `anchorsFor` továbbhív; a metódusok törzse szó szerint költözött.
- **4.3** Törzsadat (`context/catalog.ts`): növendékek, erőforrások és fajtájuk, a flotta, a növendék limitszabályai, a
  preferált gép (`familiarity`), a kérés lehetséges gépei és termei (`resourcesFor`), a terem-segédek.
  **Kész (2026-12-05):** `Catalog`, a kontextus `catalog` mezője; a `student`, `resource`, `resourceKind`, `familiarity` és
  `resourcesFor` továbbhív, a belső hívások (flotta, limitszabályok, terem-segédek) a `catalog`-ot használják.
- **4.4** Időjárás (`context/weather.ts`): a bázis és az útvonal-repülőterek órái, az óránkénti megítélés
  gyorsítótárral, `flightWeather`, `flyabilityRaw`, van-e előrejelzés.
  **Kész (2026-12-05):** `WeatherView`, a kontextus `weather` mezője; az `assessment`, `flightWeather` és `flyabilityRaw`
  továbbhív, a kiértékelés „van-e előrejelzés” kifejezése a `hasForecast` lett.
- **4.5** A FlightLogger-foglalások indexei (`context/existing.ts`): ütközési intervallumok, a gépnapok repülései, a
  gép keretét fogyasztó repülések, a növendékek jövőbeli repülései, az oktató napi repülései.
  **Kész (2026-12-05):** `ExistingBookings`, a kontextus `existing` mezője (a `bookings` innen jön). A kontextus a
  térképek helyett a lekérdezéseit hívja (`intervals`, `flightStartsOn`, `usageOf`, `isOwnUsageRef`, `futureFlightsOf`,
  `ownFlightsOn`); a `LONG_BOOKING_MS` is ide került.
- **4.6** Limitek (`context/limits.ts`): az alap-tevékenységek, a naplók és a vállalt limitek változatainak (HJ-012)
  újraépítése, a limit-figyelmeztetések.
  **Kész (2026-12-05):** `LimitBook`, a kontextus `limits` mezője; az `activityOf` továbbhív. A kontextus újraépítése két
  részre vált, ugyanabban a sorrendben: a foglaltsági index és a tervezett tevékenységek (`LimitExtra`) a kontextusban
  maradnak (4.8), utána a `limits.rebuild` építi a naplókat. Új típus: `Reservation` (a lefoglalt idő, `types.ts`).
- **4.7** Gépóra-keret (`context/aircraftBudget.ts`): a gép kerete, a várható karbantartás, a saját foglalás, a
  keret-ellenőrzés (SZB-06, SZB-20).
  **Kész (2026-12-05):** `AircraftBudget`, a kontextus `budget` mezője; a `maintenanceLimitsOf`, `maintenanceOutlook` és
  `isOwnUsage` továbbhív. A terv repüléseit egy visszahívás adja (az elhelyezések, utána a beszámított lefoglalások,
  minden hívásnál frissen); a 4.8-ban ezt a foglaltság adja.
- **4.8** Foglaltság (`context/occupancy.ts`): elhelyezések és lefoglalások, a motorpróba-igazítás, a foglaltsági index,
  csapatok, standby párok, feladatsor, a változásverziók.
  **Kész (2026-12-05):** `Occupancy`, a kontextus `occupancy` mezője, a napi lekérdezésekkel együtt (az oktató napi
  órái és szünete, a gép napi első repülése, repül-e már aznap). A kontextus metódusai továbbhívnak; a `set…` metódusok
  utána a jelöltek gyorsítótárát ürítik (az a 4.9-ig a kontextusé, a verziókat a foglaltságtól olvassa). Az `reevaluate`
  a `withoutPlacement` művelettel fut (ugyanaz a kivétel–újraépítés–visszatétel sorrend), a gépóra-keret a
  `budgetFlights`-ot kapja. Futásidő a HEAD-del egymás után mérve: 4227 ms, illetve 4223 ms.
- **4.9** Kiértékelés (`context/evaluate.ts`): a kizáró feltételek, figyelmeztetések és részpontok a részekből, a
  jelöltek gyorsítótára (H04), a „miért nincs hely” (TRV-16) és a résekhez igazított kezdőidők. Ha 300 sornál több,
  két commit.
  - **4.9a kész (2026-12-05):** `Evaluator` (`context/evaluate.ts`), a kontextus `evaluator` mezője: a kiértékelés
    törzse, a szűkösség-pont (`setScarcity`) és a segédeik (ütközés, sürgősség, napi sorrend, ráérés a gyorsítótárával).
    A kontextus `evaluate` és `setScarcity` metódusa továbbhív; a részeket egy `EvaluatorParts` objektum adja át.
  - **4.9b kész (2026-12-05):** `CandidateCache` (`context/candidates.ts`, a kontextus `candidates` mezője): a jelöltek
    gyorsítótára (H04) a limit-gyorsítótárral; a `set…` metódusok a `candidates.clear()`-t hívják, ugyanott, ahol eddig
    a saját ürítést. `SlotSearch` (`context/slotSearch.ts`, a kontextus `slots` mezője): a résekhez igazított kezdőidők
    és a „miért nincs hely” (TRV-16); a kontextus `timesAt` műveletét visszahívásként kapja. Az `evaluateCandidate`,
    `gapAnchorsFor` és `diagnoseNoSlot` továbbhív. Futásidő a HEAD-del felváltva mérve: 4222/4242 ms, illetve 4202/4252 ms.
- **4.10** A hívók átállása: ahol egyszerűbb, a pipeline és a többi belépési pont közvetlenül a részt használja; a
  homlokzaton csak a tényleg közös felület marad.
  **Kész (2026-12-05), két commitban:** 4.10a: a pipeline szakaszai, az `explore`, `openings`, `teams`, `weekWatch` és a
  tesztek a csak továbbhívó homlokzati metódusok helyett a részt hívják (100 hívás, pl. `ctx.occupancy.place`,
  `ctx.catalog.resourcesFor`, `ctx.calendar.anchorsFor`, `ctx.candidates.evaluate`, `ctx.slots.diagnoseNoSlot`). 4.10b:
  a homlokzatról törlődött a 35 továbbhívó metódus és a `bookings` mező. Maradt: a részek, a közös időkeret (`tz`,
  `nowMs`, `today`, `weekDays`, `horizonEnd`, `stepMinutes`), a `replanning`, a több részt összefogó műveletek (`setTeams`,
  `setStandbyBookings`, `setSequences` a gyorsítótár ürítésével; `evaluate`, `reevaluate`) és az időpontok számítása
  (`timesAt`, `timesOfSlot`, `timesOfDecision`, `timesOfRecorded`, `slotOf`). Futásidő a HEAD-del felváltva mérve:
  4356/4336 ms, illetve 4399/4483 ms.
- **4.11** A befagyasztott motor (`engineLegacy`), az árnyékszál és a DEV-jelvény törlése (3.0). **Mérföldkő.**
  **Kész (2026-12-05):** törölve a `src/core/engineLegacy/` és a tesztje, a DEV árnyékszál (`src/renderer/src/shadow/`) a
  tesztjeivel, a `@dev-tools/shadow` alias, az ESLint-tiltás és a csomagolási őr harmadik jelölője. A felhasználó
  döntése: az árnyékszállal együtt az „Invariáns: N sértés” jelvény és a „Lépésnapló” gomb is megszűnt (a 3.4c és 3.6b
  DEV-része); az invariánsokat és a lépésnaplót ezután a tesztek ellenőrzik, a lépésnapló felületre vitele az 5. fázis
  döntése. A DEV- és a fő build helyben kipróbálva: a csomagolási őr mindkettőt elfogadja, a másik csatornára
  elutasítja, és a kimenetben nincs a törölt kód nyoma.
  - **A fázis kész, mérföldkő (2026-12-05):** a `context.ts` 1781 sorról 236 sorra fogyott (homlokzat: a részek, a közös
    időkeret, a több részt összefogó műveletek és az időpontok számítása); 12 rész a `context/` alatt, a leghosszabb az
    `evaluate.ts` (416 sor) és az `occupancy.ts` (368 sor). Az aranyminta végig bájtra azonos (1528 hívás), a futásidő
    lépésenként a HEAD-del felváltva mérve változatlan (kb. 4,2–4,4 mp, kiinduló 4,8 mp), a háló próbája 9/10-et kap el,
    mint kiinduláskor (csak az ismert hiány, a kizáró kód súlya csúszik át).

### 5. Felület

- A `state.tsx` szétbontása területenként (adat, beállítások, döntések, tervezet, rögzítés), kifejezett
  műveletekkel és származtatott értékekkel.
- A nagy képernyők (`RecordingList`, `DraftView`, `settingsEditors`) kisebb összetevőkre bontása.
- A feltárt UX-hibák (S2, S3) javítása.
- (javaslat, a felhasználó dönt) Összetevő-tesztek: `@testing-library/react` + `jsdom`, új fejlesztői függőségek.

**Mérföldkő.**

A felhasználó döntése (2026-12-05): előbb felületi háló, utána a bontás. Lépések (a 5.1-től mindegyik külön
refaktor-commit; az aranyminta és a felületi háló végig azonos):

- **5.0** Felületi háló: `@testing-library/react`, `@testing-library/dom` és `jsdom` fejlesztői függőségként (pontos
  verzióval); a `tests/ui/` tesztjei jsdom-környezetben a teljes felületet (`AppProvider` + `App`) futtatják a böngészős
  előnézet szintetikus adatával (`browserDemoApi`), rögzített idővel. A heti munkafolyamatot járják be: indulás és
  Indítópult, Heti igények, Tervezet, Dilemmák (döntés, „a többit döntse el a rendszer”), Rögzítési lista,
  Figyelmeztetések, Beállítások (mentés), hétváltás. A felület motorhívásai az aranymintába is bekerülnek, így a
  bontás közben az is kiderül, ha a felület más bemenettel hívja a motort.
  **Kész (2026-12-05):** 7 tesztfájl, 8 teszt, 43 pillanatkép (`tests/ui/`), a felület 455 motorhívása a manifestben
  (összesen 1983). Hamis óra és lépésenkénti léptetés (`settle`); az igényt felvevő tesztek fájlonként egyedül (a
  `newRequestId` számlálója miatt). A böngészős előnézet a feladatsor-fájlokat egyszer tölti be (a felületi teszt
  determinizmusához). Három teljes futás azonos; próba: ha a felület nem adja át az előző tervet a motornak, egy
  pillanatkép és a hívásnapló is jelez. Új parancs: `npm run ui:update`; a szabályok a `tests/golden/README.md`-ben.
- **5.1** A `state.tsx` tiszta segédei és állandói külön modulba (`state/`); a pontos területi határokat ekkor rögzítjük.
  **Kész (2026-12-05):** `state/types.ts` (`ScreenId`, `Phase`, `AppContextValue`, `SideWatch`, `RouteWeatherState`),
  `state/context.ts` (`AppContext`, `useApp`), `state/clock.ts` (`DEFAULT_TZ`, `useNow`, `todayIn`), `state/helpers.ts`
  (az állandók, `watchable`, `dataAffecting`, valamint a beágyazott számításokból kiemelve: `lastSeenOf`, `inventoryDiff`,
  `pickSideWatch`, `restoreDismissedStudents`, `missingRouteAirports`, `routeWeatherLoaded`, `routeWeatherFailed`). A
  `state.tsx` (867 → 697 sor) csak az `AppProvider`; a `useApp`, `useNow`, `todayIn` és a típusok onnan továbbexportálva,
  így a képernyők importja nem változott. A `state/` alatt nincs `index.ts`, a `./state` a `state.tsx`-re mutat.
  **Területi határok.** Viselkedést csak az effektek sorrendje hordoz (a `useState`, `useRef`, `useCallback`, `useMemo`
  sorrendje nem): ugyanabban a véglegesítésben a React deklarációs sorrendben futtatja őket, és egyesek időzítőt
  indítanak, a tervet írják vagy a tervező szálat hívják. A mostani sorrend (E1–E21):

  | # | Effekt | Terület |
  |---|---|---|
  | E1 | `settingsRef` frissítése | beállítások |
  | E2 | bezárás előtti mentés (`onCloseRequest`) | heti terv |
  | E3, E4 | a tervező szál leállítása; `useNow(5 perc)` | tervezés |
  | E5 | indulás: beállítások betöltése, első hét | adat |
  | E6 | útvonal-időjárás (500 ms) | útvonal-időjárás |
  | E7 | késleltetett újratervezés (120 ms) | tervezés |
  | E8 | hét közbeni figyelés a nyitott hétre | figyelés |
  | E9–E11 | FlightLogger-átvétel, dilemma-mérőszám, automatikus feladatválasztás | heti terv |
  | E12–E17 | a háttérfigyelés ref-jei, a többi hét figyelésének indítása | háttérfigyelés |
  | E18–E20 | importcsomag utáni frissítés (ref-ek, figyelők) | háttérfigyelés |
  | E21 | óránkénti frissítés (5 perces időzítő, fókusz) | háttérfigyelés |

  Ezért egy terület akár két hookot is kap, és az `AppProvider` ebben a sorrendben hívja őket: `useSettingsStore` (E1) →
  `useWeekPlanStore` (E2) → `usePlannerWorker` (E3, E4) → `useDataLoader` (E5) → `useRouteWeather` (E6) → `usePlanning`
  (E7) → `useWeekWatch` (E8) → `useWeekPlanSync` (E9–E11) → `useBackgroundWatch` (E12–E21). Az effekt nélküli részek
  (állapot, ref, művelet) oda kerülnek, ahol a használóik elérik; egy ref-et deklarálhat korábbi hook, de a frissítő
  effektje a helyén marad. A navigáció (`screen`, `settingsTab`, `leaveGuard`) effekt nélküli, az `AppProvider`-ben
  marad. A hookok közötti függés paraméteren át megy (a hookok nem olvasnak kontextust).
- **5.2** Beállítások: `useSettingsStore` (`phase`, `settings`, `settingsRef`; E1).
  **Kész (2026-12-05):** `state/useSettingsStore.ts` (a `timezone` származtatása is ide került); a `state.tsx` 690 sor.
  A hookból jövő állapotbeállítókat és a `settingsRef`-et a `react-hooks/exhaustive-deps` szabály a függőségi listákba
  kéri (9 helyen): ezek azonossága állandó, így a felvételük nem változtat azon, mikor fut egy effekt vagy készül új
  függvény. A további hookoknál ugyanígy.
- **5.3** Heti terv: `useWeekPlanStore` (`weekStart`, `weekPlan`, `nextLocks`, `sideWatches`, `saveError`, a késleltetett
  mentés, `persist`, `updatePlan`; E2) és `useWeekPlanSync` (E9–E11).
  **Kész (2026-12-05):** `state/useWeekPlanStore.ts` (a `useSettingsStore` után, E2) és `state/useWeekPlanSync.ts` (a
  korábbi E9 helyén; az E10 és az E11 között nem volt effekt, így az E9–E11 egyben maradhatott); a `Planned` típus a
  `state/types.ts`-be került; a `state.tsx` 618 sor. A hookból jövő ref neve `savesRef`: a React Compiler lintje a
  `…Ref` nevű azonosítót tekinti ref-nek, különben a `.current` olvasását függőségnek veszi, és kihagyja a komponenst.
- **5.4** Adat: `useDataLoader` (a betöltés állapota és sorszámai, `showBundle`, `loadData`, `loadWeek`, indulás,
  `saveSettings`, `finishSetup`, `refresh`, `setWeek`, `resetApp`, a gép- és teremlista változása; E5).
  **Kész (2026-12-05):** `state/useDataLoader.ts` (283 sor) a `useNow` után, az E5 régi helyén; a `state.tsx` 444 sor. A
  háttérfigyelés által is használt ref-ek a hookból jönnek: `loadingRef`, valamint átnevezve `bundleWeekRef` (volt
  `bundleWeek`) és `importRefresherRef` (volt `importRefresher`; a háttérfigyelés hozza létre, a betöltés jelez neki).
- **5.5** Tervezés: `usePlannerWorker` (E3, E4) és `usePlanning` (`planInput`, a terv és a hibája, `autoResolve`,
  `previewIssues`, `findOpenings`, `trialOpening`; E7).
  **Kész (2026-12-05):** `state/usePlannerWorker.ts` (a `useWeekPlanStore` után) és `state/usePlanning.ts` (158 sor, az
  E7 régi helyén; a négy művelet effekt nélküli, így az E8–E11 elé kerülhetett). Az `autoResolve` a `weekPlanRef`-et
  paraméterként kapja: a deklarációja a `usePlanning` hívása elé került, a frissítő effektje (E15) a helyén maradt. A
  `state.tsx` 339 sor.
- **5.6** Figyelés és útvonal-időjárás: `useRouteWeather` (E6), `useWeekWatch` (E8), `useBackgroundWatch` (E12–E21,
  `sideWatch`, `openSideWatch`, `markImportSent`).
  **Kész (2026-12-05):** `state/useRouteWeather.ts`, `state/useWeekWatch.ts`, `state/useBackgroundWatch.ts` (227 sor; a
  háttérfigyelés tíz effektje egyben, az `AppProvider` végén). A `leaveGuard` neve `leaveGuardRef` lett (a hook
  paraméterként kapja, a React Compiler lintje a `…Ref` nevet tekinti ref-nek), a `phase.kind` helyett a hook
  `phaseKind`-ot kap (ugyanaz a szöveges érték, így a függőségek összevetése nem változik). **A `state.tsx` bontása kész:**
  867 → 156 sor, csak a hookok hívása a rögzített sorrendben (E1–E21), a navigáció és a kontextus értéke; a `state/`
  alatt 13 modul, a leghosszabb a `useDataLoader.ts` (283 sor). Az Electron-build (`npm run build`) is lefut.
- **5.7–5.9** A nagy képernyők bontása: `RecordingList` (1330 sor), `settingsEditors` (1065 sor), `DraftView` (960 sor).
  **5.7 kész (2026-12-05):** a `RecordingList.tsx` 1330 → 316 sor (állapot, import, az állás és a napok listája); a
  `screens/recording/` alatt: `rows.ts` (a tételek, az állapotcímkék és a számítások, tisztán), `rowKit.tsx` (a sorok közös
  segédei és a `rowShell`), `changeRows.tsx` és `planRows.tsx` (a sorok), `WatchSection.tsx`, `fields.tsx`. A sorok
  továbbra is a renderelés közben hívott függvények (nem új komponensek), egy `RowContext` paraméterobjektummal: a React-fa
  és a kulcsok változatlanok. A bontás után a React Compiler lintje a renderelés közbeni órát (`Date.now()`) jelzi:
  ez régi, a nagy komponenst a fordító eddig kihagyta; HJ-073 (S4), a sorra kivétel került.
  **5.8 kész (2026-12-05):** a `settingsEditors.tsx` (1065 sor) helyén a `components/settings/` 10 modulja, fülenként:
  `airport.tsx` (a heti időablak-táblázattal), `workTime.tsx`, `aircraft.tsx` (gépek és karbantartás), `classrooms.tsx`,
  `students.tsx` és `studentRow.tsx`, `weather.tsx`, `planning.tsx` (súlyok és tervezés), `limits.tsx`, valamint a közös
  `shared.ts` (`Props`, `cleanLimits`, `canonical`); a leghosszabb az `aircraft.tsx` (256 sor). A szerkesztők ugyanazok a
  komponensek, a kódjuk soronként azonos (csak az importok és a modulfejlécek újak); a `FirstSetup` és a `SettingsScreen`
  közvetlenül a modulokból importál.
  **5.9 kész (2026-12-05):** a `DraftView.tsx` 960 → 301 sor (állapot, a nap adatai, az idővonal és a panelek váza); a
  `screens/draft/` alatt: `timeline.tsx` (lépték, `Row`, `Drag`, `shifted`), `kit.ts` (`DraftContext` paraméterobjektum és a
  közös adatok: igények, csapatok, FlightLogger-foglalások, kijelölés, `moveTo`/`moveTeamTo`), `dragHandlers.ts` (húzás,
  billentyű), `blocks.tsx` (az idővonal blokkjai és az oktatói sáv), `flDetails.tsx`, `whyPanel.tsx` („Miért ide?”),
  `notPlanned.tsx`. Az 5.7 módszere: a blokkok és a panelek renderelés közben hívott függvények, a React-fa és a kulcsok
  változatlanok. A React Compiler lintje (`react-hooks/refs`) a kitnek átadott sáv-refet jelzi: a fordító refet olvasó
  függvényt csak JSX-tulajdonságként vagy hooknak átadva fogad el, a kit pedig csak a pointerdown eseményben olvassa;
  a `draftKit` hívására egysoros kivétel került indoklással (a buildben nincs fordító, futásidejű különbség nincs).
- **5.10** UX-hibák: 2026-12-05-én nincs nyitott felületi S2/S3 (mind javítva). Ami a háló vagy a bontás közben
  előkerül, HJ-bejegyzést kap; a javítás sorrendjéről a felhasználó dönt. A fázis végén is így van: a bontás közben
  egy új tétel került elő (HJ-073, S4, a felhasználó döntésére vár); a nyitott S2-k (011, 014, 020–023) a motor és a
  figyelés „3+” csoportjába tartoznak.

### 6. Főfolyamat és adatfolyam

`src/main/data/refresh.ts`, `mapping.ts`, a FlightLogger-import és a frissítés: egységes hibakezelés, csendes
hibák (elnyelt kivételek, mindent eltakaró alapértékek) felszámolása. **Mérföldkő.**

Felmérés (2026-12-05): a `refreshLive` (`src/main/data/refresh.ts`, 591 sor) egyetlen kb. 320 soros függvény. 13
párhuzamos részt indít (`partRunner`), majd sorban összerakja a névjegyzéket és a heti adatot. A gépek, a heti és a
korábbi foglalások hibája végzetes (HJ-003), a többi rész hibája az `errors` listába kerül. A főfolyamatban kb. 60 `catch`
van; nagy részük szándékos (a gyorsítótár olvasásának vagy írásának hibája nem rontja el a betöltést), de nyomot egyik sem
hagy. A motor aranymintája ezt az utat nem fedi (a `refreshLive` nem a motor része), csak a `tests/main/data/refresh.test.ts`
célzott elvárásai; a FlightLogger-import (`src/core/flImport/importBookings.ts`) függvényei viszont a hálóban vannak. Ezért
itt is előbb háló jön, és a csendes hibák javítása viselkedésváltozás: a felhasználó dönt róla.

- **6.0** Háló a frissítésre (`tests/main/data/refreshNet.test.ts`, leírás: `tests/golden/README.md`).
  **Kész (2026-12-05):** 37 forgatókönyv a szintetikus szerverrel, amely a teszten belül a valódi szűrőket is utánozza
  (időablak, átfedés, `changedAfter`); szöveges pillanatkép a kérésekről, a részek indítási sorrendjéről, a hibákról, a
  csomag részeiről (lenyomattal) és a mentett gyorsítótárakról; `npm run refresh:update`. A háló próbája: a `refresh.ts`
  14 szándékos hibájából 13-at elkap (a 14. védekező feltétel, valószerű sorrend nem éri el). A pillanatképek már most
  mutatnak csendes viselkedést (a 6.1 kiindulópontja): a gyorsítótár olvasási és írási hibája nyomtalan; ha a haladás
  vagy a saját repülések letöltése hibás, a csomagban üres haladás, illetve repült idő áll (a hibalistában jelezve, de a
  motor így számol vele); egy időjárási modell kiesése nem kerül a hibák közé.
- **6.1** Feltárás (`/fb-hibavadaszat`): a `src/main` (data, net, gyorsítótárak, ipc, update) és a `src/core/flImport`
  minden `catch`-e és mindent eltakaró alapértéke besorolva: szándékos (marad, a 6.4-ben megnevezett segédet kap) vagy
  csendes hiba (HJ-bejegyzés, `it.fails`). Javítás nincs; a sorrendről a felhasználó dönt.
  **Kész (2026-12-05):** 81 `catch` a `src/main` alatt; a `src/core/flImport`-ban nincs `catch`, az alapértékei (`?? []`,
  hiányzó név helyett az azonosító, a szkript ezt jelzi) szándékosak és láthatók. Besorolás:
  - *Csendes hiba* (`tests/feltaras/fofolyamat-csendes.test.ts`, `it.fails`): **HJ-074** (a saját repülések hibájánál nulla
    múltbeli repült idő a limitekhez), **HJ-075** (a haladás hibájánál üres haladás: az automatikus feladat a feladatsor
    eleje), **HJ-076** (a ráérés hibájánál a személy szabad, az oktatónál nyomtalanul; csak az első hiba, név nélkül),
    **HJ-077** (a mérés fájljának olvasási hibája után a mentés felülírja a felgyűlt mérést). Közös minta a frissítésben: a
    hibás rész helyén üres érték áll, amelyet a motor valós adatnak vesz, holott az előzmény-gyorsítótárban ott a korábbi.
  - *Szándékos, jelzett* (a hiba az `errors`-ba vagy a felületre kerül, a következmény látható vagy semleges): a frissítés
    többi része (`partRunner`; a termek, a névjegyzék, az osztályok, a feladatlista és az időjárás hibája; hiányzó
    időjárásnál a motor semleges értékkel számol), egy időjárási modell kiesése (a „Tervezés (súlyozott, N modell)” felirat
    és az összevetés mutatja; a helyet nem fedő modell rendes állapot), a programlista és a tárgyak (`theoryCatalog`), a
    METAR és a mérés mentése (`modelSkill`), az útvonal-időjárás repülőterenként (`routeWeather`), a feladatsor-fájlok.
  - *Szándékos, nyomtalan* (marad; a 6.4 megnevezett segédje kapja): a gyorsítótárak olvasása, írása és ritkítása (az
    előzmény és a katalógus a `refresh.ts`-ben, `catalogCache`, `dataCache`, a heti csomag mentése és betöltése az
    `ipc.ts`-ben, a `theoryCatalog` gyorsítótára) – a hibájuk legfeljebb teljes letöltést vagy üres indulást okoz; a
    foglalási időzóna-figyelmeztetés ismeretlen időzónánál; a bezárás előtti mentés kérése (`closeGuard`: elakadt felület nem
    tarthatja vissza a bezárást); a frissítési beállítás alapértéke (`prefsStore`); a feladatsor-mappa hiánya
    (`syllabusStore`); a `modelSkill` sorba állítása; a frissítő takarítása (`install.ts`, `githubSource.ts`); a `buildInfo`;
    az OCR munkaszál leállítása.
  - *Átalakító* (jobb üzenettel továbbdob vagy állapotba tesz, nem csendes): `allowedFetch`, `readOnlyGuard`, a
    FlightLogger-kliens (időtúllépés, nem JSON válasz, kisebb lap összetettségi hibánál), `openMeteo`, `metar`, a titok- és
    beállítástárolók (csak az ENOENT), `rendererNetworkPolicy`, `verify.ts`, `updaterCore`, `index.ts`, `decode.ts`, a
    DEV-eszközök.
- **6.2** A `refresh.ts` bontása a `data/refresh/` alá: `parts.ts` (`Outcome`, `partRunner`, `splitRange`, `uniqueById`),
  `history.ts` (az előzmény-gyorsítótár típusai, `isFresh`, `incremental`), `catalog.ts` (a feladatkatalógus gyorsítótára,
  `loadCatalog`), `directory.ts` (a névjegyzék összerakása). A `refresh.ts` homlokzat marad (`refreshLive` és re-exportok:
  a `dataCache`, a `catalogCache`, az `ipc` és a tesztek innen importálnak; mappa-index nincs, így a `./data/refresh` a
  fájlra mutat).
  **Kész (2026-12-05):** `refresh.ts` 591 → 385 sor; `refresh/parts.ts` (62), `history.ts` (72, a `PAST_BOOKING_DAYS` és a
  `HISTORY_FULL_REFRESH_DAYS` is), `catalog.ts` (64, a `CATALOG_OVERLAP_MS` is, amelyet az előzmény és a névjegyzék is
  használ; a `loadCatalog` csak a klienst és a katalógus-gyorsítótárat kapja), `directory.ts` (103: a `UserDirectoryCache`,
  a szerepkör felhasználóinak letöltése `usersOfRole`-ként, és az `assembleDirectory`). A kód szó szerint költözött
  (sor-multihalmaz összevetés a HEAD-del); a frissítési háló, a felületi háló és az aranyminta változatlan, a build átmegy.
  Tanulság: az első változatban az `assembleDirectory` `async` volt, és maga várta be a részeket. Ez egy plusz
  mikrotaszk-ütemet hozott, és a háló a „végzetes: gépek” forgatókönyvben jelezte (a megszakadáskor 3/13 rész volt kész a
  2/13 helyett). Ezért a részeket a `refreshLive` várja be a régi sorrendben (a gépek hibája azonnal végzetes), az
  összerakás szinkron. A 6.3-ban ugyanez a szabály: a szakaszfüggvény ne iktasson be új `await`-et a bevárások közé.
- **6.3** A `refreshLive` szakaszokra: a részek indítása és a heti adat összerakása külön függvényben, paraméterobjektummal;
  a részek indítási sorrendje (az előrehaladás szövege) és a hibák sorrendje változatlan.
  **Kész (2026-12-05):** `refresh.ts` 385 → 135 sor, a `refreshLive` vezérlő (kb. 90 sor): kapcsolódás, a részek
  indítása, a bevárások a régi sorrendben a végzetes ellenőrzésekkel (gépek, foglalások, korábbi foglalások), a szakaszok
  hívása, az előzmény-gyorsítótár mentése, a csomag. Új részek: `refresh/context.ts` (a `RefreshDeps`, és a
  `RefreshContext` paraméterobjektum: bemenet, hét, pillanat, hibalista, előrehaladás, hozzárendelt növendékek, teljes-e),
  `refresh/start.ts` (`startParts`: a 13 rész indítása szinkron, a régi sorrendben; a `RefreshParts` típus ebből jön),
  `refresh/week.ts` (szinkron szakaszok: ráérések, katalógusforrások, a növendékek adatai, az oktató repülései, időjárás, a
  két csomag-összerakó). A szakaszok szinkronok, és minden `await` a `refreshLive`-ban maradt a régi sorrendben (a 6.2
  tanulsága); a szinkron feldolgozás egy része a következő bevárás után fut, ami tiszta számításnál nem viselkedés. A
  csomag kulcssorrendje változatlan (a háló a teljes csomag lenyomatát is nézi). A frissítési háló (keverve is), a felületi
  háló és az aranyminta változatlan, a build átmegy.
- **6.4** Egységes hibakezelés viselkedés nélkül: a szándékosan elnyelt hibák egy megnevezett segéden át, így kereshetők és
  dokumentáltak; a frissítés IPC-kezelőjének logikája (megszakítás, előrehaladás, gyorsítótárak, mentés) az `ipc.ts`-ből
  Electron nélkül tesztelhető modulba.
  **Kész (2026-12-05), két commitban:**
  - *6.4a* (`d5c08ab`): `src/main/ignoredErrors.ts` – `ignoreError(ok, hiba)`, `ignored(ok)`, `ignoredAs(ok, alapérték)`; az
    okok: `cache` (gyorsítótár olvasása, írása, ritkítása), `cleanup` (takarítás, megszakított letöltés, karantén-jelölés,
    OCR munkaszál), `fallback` (dokumentált alapérték), `notBlocking` (sorba állítás, bezárás előtti mentés). A 6.1
    „szándékos, nyomtalan” helyei (20 fájl) ezen át nyelik el a hibát; a segéd a hibával nem csinál semmit (naplózás
    később ide köthető, személyes adat nélkül). A `.catch(() => X)` helyére `.catch(ignored…)` került: ugyanannyi
    mikrotaszk (a 6.2 tanulsága; a `tests/main/ignoredErrors.test.ts` ellenőrzi); a `try/catch` blokkok szerkezete
    változatlan, a `try/await/catch` nem lett `.catch` (az plusz ütem volna). Az ESLint a `src/main` alatt tiltja a
    paraméter nélküli `.catch(() => …)` kezelőt; a HJ-077 két helye (a `modelSkill` betöltése és a `skillStore` olvasása)
    jelölten, a segéd nélkül maradt a javításáig (6.5).
  - *6.4b*: `src/main/data/refreshRunner.ts` – `createRefreshRunner(deps)`: `refresh(kérés)` és `cancel()`; a futó frissítés
    (H24), a kulcs ellenőrzése, az előrehaladás (kérések, várakozás), a kliens, a feladatsorok, a gyorsítótárak és a hét
    mentése (csak teljes frissítésnél, a hibája elnyelve), a megszakítás utáni hiba – az eredeti sorrendben. Az `ipc.ts`-ben
    csak a bemenet ellenőrzése és az Electron-kötés maradt (útvonalak, `safeStorage`-titkosítás, `event.sender`); 332 → 303
    sor. Teszt: `tests/main/data/refreshRunner.test.ts` (7 eset a szintetikus szerverrel; a futtató hat szándékos hibáját
    mind elkapja).
  Az aranyminta (1983 hívás), a felületi és a frissítési háló (keverve is) változatlan, a build átmegy.
- **6.5** A 6.1 csendes hibáinak javítása a felhasználó döntése szerinti sorrendben, külön „Viselkedés: HJ-xxx” commitokban.
  A felhasználó döntése (2026-12-05): a HJ-074 és a HJ-075 elsőként, a korábbi adat pótoljon, jelezve. **HJ-074, HJ-075
  javítva (`e7b0080`):** a haladás vagy a saját repülések hibájánál az előzmény-gyorsítótár legutóbbi sikeres letöltése
  számít, a hibasor megmondja, mikori; nélküle a frissítés végzetes hiba (mint a HJ-003). A sikeres részek mentése a pótlás
  elé került, így végzetes hibánál is megmaradnak. A frissítési hálóban 3 forgatókönyv változott (indokolva a commitban),
  az aranyminta és a felületi háló változatlan. **HJ-076 javítva (`d292732`):** minden hibás ráérés névvel a hibák között,
  a pillanatkép `availabilityFailed` jelölése, a motor külön figyelmeztetése (az oktatóra is); a frissítési hálóban a két
  ráérés-forgatókönyv változott. **HJ-077 javítva (`50808f6`):** a mérés tárolója csak a hiányzó fájlt veszi üresnek; a nem
  olvasható fájlnál nincs mentés, a hiba jelzett; a hálók változatlanok. A 6.1 csendes hibái mind javítva (a
  `fofolyamat-csendes.test.ts`-ben nincs több `it.fails`). **HJ-073 javítva (`6b4ae09`):** a Rögzítési lista az adat korát
  renderelés közben a saját percenkénti órájával (`useNow`) számolja, a kattintás a pillanatnyi idővel; a lint-kivétel törölve.
  A tényleges késés kb. 1 perc volt (az App órája újrarajzolt), nem 5; új felületi teszt őrzi. A 6.5 kész (2026-12-06).
- **6.6** Mérföldkő: `golden:proba`, a hálók változatlanok, kipróbálás a Foglalástervező DEV-ben.
  **Kész (2026-12-06):** golden:proba 9/10, mint kiinduláskor (csak az ismert hiány). A négy „Refaktor:” commit (6.2–6.4)
  egyik hálót sem érintette; a pillanatképek és a manifest csak a „Viselkedés:” commitokban változtak (HJ-074/075, HJ-076,
  HJ-073), indokolva. A futásidő az 5. fázis mérföldkövével felváltva mérve azonos (mindkettő 6,7 mp; a gép terhelt, a
  kiinduló 4,8 mp-et egyik sem hozza). A frissítési háló próbája (28 szándékos hiba a `refresh.ts`-ben és a `refresh/`
  részeiben): a háló 20-at kap el, a célzott tesztek további 2-t (a HJ-074/075 pótlásának szűrői). Ugyanez a próba a 6.0
  állapotán 18-at kap el 24-ből (a többi kód még nem létezett), tehát a bontás nem vesztett lefedettséget. Mindkét állapotban
  átcsúszik 6: a gyorsítótárak frissességi határai (előzmény 7 nap, feladatlista 30 nap, névjegyzék 12 óra), az előrejelzés
  16 napos felső korlátja, az egy évnél régebbi repülés kiszűrése a gyorsítótárból és más növendékek haladásának kiszűrése.
  Ezekhez a hálóban nincs forgatókönyv; a bővítésről a felhasználó dönt. **Bővítve (2026-12-06, a felhasználó döntése):**
  nyolc új forgatókönyv (45): 3 órás, 3 és 10 napos gyorsítótár, távoli hét (16 napos előrejelzés), az egyéves ablakból
  kicsúszó repülés (a HJ-074 pótlásában is), a már nem hozzárendelt növendék haladása és az új növendéket nem fedő
  gyorsítótár (HJ-075). A próba a repóba került (`npm run refresh:proba`, `tests/main/data/proba.sh`): 28/28. A meglévő
  37 pillanatkép nem változott.

### 7. Zárás

`/code-review high` a `refaktor-alap..dev` különbségre, a dokumentáció (koncepció, CLAUDE.md „Felépítés”)
frissítése, a Claude Docs-beli koncepciódokumentum szinkronizálása. A `main`-re a felhasználó adja ki.

Lépések (2026-12-06, a felhasználó „Mehet a 7. fázis” jóváhagyásával):

- **7.0** Kódátnézés: `/code-review high` a `refaktor-alap..dev` különbség `src/` részére (147 fájl, kb. 18 ezer
  módosított sor). A talált hibák HJ-bejegyzést kapnak (bizonyíthatónál `it.fails` teszttel); javítás nincs, a
  sorrendről a felhasználó dönt.
  **Kész (2026-12-06):** a négy szempont (soronkénti átnézés, a törölt viselkedések nyomon követése, a hívók és hívottak,
  a CLAUDE.md szabályai) két hibát talált, mindkettő a refaktor előttről vagy a hibajavítások hiányos pontjáról, nem a
  refaktor-lépésekből: **HJ-078** (S4, a „Van még hely?” ablak a le nem jött ráérést „nincs megadott”-nak írja; a HJ-076
  javítása ide nem jutott el; levezetés) és **HJ-079** (S3, gyors A → B → A hétváltásnál a visszatöltött tervezet a
  módosítás előtti lehet, mert a tároló a mentést és a betöltést nem sorolja egymás után; `tests/feltaras/zaras-atnezes.test.ts`).
  A 6.4a átalakításai (a `.catch(() => …)` helyek) mind ugyanazt az alapértéket adják, mint előtte.
- **7.1** Követelmény-lefedettség (aranyszabály 5): a `kovetes.sh` kimenete a `refaktor-alap`-hoz képest nem romlott.
  **Kész (2026-12-06):** azonosítónként összevetve a `refaktor-alap` és a `dev` kimenetét (a szkript azonos): ami előtte
  le volt fedve, az most is. Az egyetlen eltűnt hivatkozás a NOV-07 tesztjelölése: a követelményt a felhasználó elvetette
  (`5aecd73`, HJ-047), a teszt sem vizsgálta. Javult: ADT-08 (eddig semmi, most kód és teszt), LIM-03, LIM-06, SZB-17 (most
  teszt is). Az új FLI-19 (HJ-070) jelöletlen volt: a kódban és a tesztben jelölve. Összesen 144 azonosító (132 MVP), ebből
  94-re kód és teszt is hivatkozik (előtte 89), 28-ra csak kód (31), 4-re csak teszt (5), 18-ra semmi (18; MVP 10, előtte 11).
- **7.2** A 7.0-ban talált hibák javítása a felhasználó döntése szerint, külön „Viselkedés: HJ-xxx” commitokban.
  A felhasználó döntése (2026-12-06): mindkettő, a HJ-079-cel kezdve. **HJ-079 javítva (`2628166`):** a tervezetek tárolója
  hetenként egymás után futtatja a mentést és a betöltést; a hálók változatlanok.
  **HJ-078 javítva (`4268961`):** a „Van még hely?” ablak a le nem jött ráérést külön jelzi, és újbóli frissítést kér;
  új felületi teszt, a hálók változatlanok. **A 7.2 kész (2026-12-06).**
- **7.3** Dokumentáció: a CLAUDE.md „Felépítés” része (a motor `pipeline/` és `context/` részei, a felület `state/`
  hookjai és képernyő-részei, a `data/refresh/`, a `refreshRunner`, az `ignoredErrors`), a koncepció érintett részei, a
  refaktor-terv lezárása.
  **Kész (2026-12-06):** a CLAUDE.md „Felépítés” része a motor, a frissítés és a felület új szerkezetével, a
  „Refaktorálás” része a hálók próbájával és a `tests/feltaras/`-sal bővült. A koncepcióban a 7.1 (a motor így készült el:
  rögzített sorrendű lépések, ellenőrzött invariáns, lépésnapló, mérőteszt) és a 13.2 (az automatikus biztonsági hálók)
  frissült. A `plan.ts` egy elavult megjegyzése (a DEV-beli invariáns-ellenőrzés a 4.11-ben megszűnt) javítva. A
  lezárás lent, a Haladás előtt.
- **7.4** A Claude Docs-beli koncepciódokumentum szinkronizálása a `docs/koncepcio.md` refaktor alatti változásaival
  (például HJ-072, ADT-04, ADT-05, SZB-03).
  **Kész (2026-12-06):** a Claude Docs-beli példány a helyi `docs/koncepcio.md` szövegére hozva, közvetlen
  szerkesztéssel (nem javaslatként); a megjegyzés-szálakhoz nem nyúltunk. Átvezetve: az engedélyezési lista és a
  rögzítés (3–4.), a módosult és az új követelmények (a NOV-07 „Később”-re téve, elvetve), az 5.10 FlightLogger-import és
  az 5.11 Frissítés és kiadás fejezet, az Open-Meteo felhőalap és a súlyozott modell-együttes (6.), a motor elkészült
  szerkezete, az új súlyok, a standby elmélet új modellje és a várható karbantartás (7.), a dilemmák, a párosítás, a
  követés és a hét közbeni figyelés (8–9.), a K27 válasza, a biztonsági hálók (13.2) és a megfeleltetés (14.). Az
  újraexportált példány a helyivel szövegre és formázásra egyezik; eltérés csak a beállítás-táblázat két sorának
  („Igény elsőbbsége”, „Plusz igény elsőbbsége”) helyében van, ezt szándékosan nem mozdítottuk.
- **7.5** Zárás, mérföldkő: `golden:proba`, `refresh:proba`, futásidő, minden háló zöld; kipróbálás a Foglalástervező
  DEV-ben. A `main`-re a felhasználó adja ki.
  **Kész (2026-12-06):** `golden:proba` 9/10, mint kiinduláskor (csak az ismert hiány: a kizáró kódok döntetlenje);
  `refresh:proba` 28/28. A teljes tesztsor zöld (121 fájl, 1415 teszt, ebből 9 bizonyító `it.fails`), az aranyminta 2193
  hívása, a felületi és a frissítési háló pillanatképei változatlanok. Futásidő: a `perf:check` önmagában 6,7 mp-et mér a
  rögzített 4,8 mp-hez képest, de a gép terhelt; a kiinduló commiton (`955de3f`, ahol a 4,8 mp készült) felváltva mérve
  7,5–7,6 mp, a HEAD-en 6,6 mp (három-három kör), vagyis a motor ugyanazon a gépállapoton kb. 12%-kal gyorsabb a
  kiindulásnál. A kipróbálás a Foglalástervező DEV-ben és a `main`-re adás a felhasználóé.

## Lezárás (2026-12-06)

A terv célja teljesült: a motor lépéssorként működik, a hibák feltárva és nagyrészt javítva, a program közben egyszer
sem romlott el. Minden átalakító lépés mellett az aranyminta bájtra azonos maradt, és a hálók ugyanannyi szándékos
hibát kapnak el, mint kiinduláskor.

| | Kiindulás (`refaktor-alap`) | Lezáráskor |
|---|---|---|
| A motor fő függvénye | `plan.ts` 1297 sor, a `plan()` kb. 1080 soros | 132 sor, csak a szakaszok sorrendje; 13 szakasz a `pipeline/stages/` alatt |
| `PlanningContext` | 1646 soros osztály | 236 soros homlokzat, 13 rész a `context/` alatt |
| A felület állapota | `state.tsx` 867 sor | 156 sor, 13 hook és modul a `state/` alatt |
| Nagy képernyők | `RecordingList` 1330, `settingsEditors` 1065, `DraftView` 960 sor | 327, 10 modul, 301 sor |
| Frissítés | `refresh.ts` 591 sor | 142 soros vezérlő, 7 rész a `data/refresh/` alatt, tesztelt `refreshRunner` |
| Tesztek | 84 fájl, 912 teszt | 121 fájl, 1415 teszt (+ 9 bizonyító `it.fails`) |
| Biztonsági háló | nincs | aranyminta (2193 hívás), felületi háló (43 pillanatkép), frissítési háló (45 forgatókönyv), invariánsok és lépésnapló |
| Követelmény-lefedettség (kód és teszt is) | 89 | 94 |
| Futásidő (24 gazdag hét, medián; felváltva mérve, 2026-12-06) | 7,5–7,6 mp | 6,6 mp (kb. 12%-kal gyorsabb) |

**Hibák:** 79 HJ-bejegyzés, ebből 65 javítva, 2 elvetve. Nyitva:

- a „3+” jelű S2-k: HJ-011, HJ-014, HJ-020–HJ-023 (a motor és a figyelés; a pipeline-szerkezetben már szakaszonként
  javíthatók);
- az S4-ek: HJ-002, HJ-051, HJ-052 (az Open-Meteo-kérés paramétereinek szűkítése, ALP-02), HJ-053, HJ-054 (a
  jelöletlen követelmények: 18 azonosítóra semmi nem hivatkozik, 10 MVP; 28-nak nincs tesztje);
- élő ellenőrzésre vár: HJ-043 (import-szkript, gyanú) és a HJ-028 jelzése.

A sorrendről a felhasználó dönt.

**Ami a refaktor után is érvényes** (CLAUDE.md „Refaktorálás és hibafeltárás”):

- „Refaktor:” és „Viselkedés:” commit külön;
- a hálók és a próbáik (`golden:proba`, `refresh:proba`) maradnak;
- az invariánsok sértése motorhiba;
- a feltárás közben talált hiba HJ-bejegyzést és `it.fails` tesztet kap.

## Haladás

| Fázis | Állapot | Megjegyzés |
|---|---|---|
| 0. Biztonsági háló | kész (2026-12-01) | hívásnapló-aranyminta, 9/10 próba elkapva; HJ-001, HJ-002 |
| 1. Feltárás | kódátnézés kész (2026-12-02); felületi bejárás (`/fb-ux`) kész (2026-12-05): HJ-056–HJ-069. Csak az appban ellenőrizhető: az első beállítás 2–7. lépése (API-kulcs kell), a vágólapos import, az Adatforrás és a Frissítés fül | 70 hibajegy: 5 S1, 30 S2, 31 S3, 4 S4 (HJ-001–HJ-070; a HJ-055 a 2. fázisban, a HJ-056–069 a felületi bejáráson, a HJ-070 a HJ-067 javítása közben került elő); a javítás sorrendje a felhasználó döntése; a HJ-058 elvetve (a felhasználó döntése: elfogadás előtt a stabilitás nem számít) |
| 2. Súlyos hibák | az 5 S1 (2026-12-02), a 7 fő S2 (2026-12-04), a többi „2” jelű S2 és az S3-ak javítva (2026-12-05) | S1: HJ-003 (9a501fe), HJ-004 (aaef256), HJ-005 (a5fee66), HJ-006/007 (c7bf3fa). Fő S2: HJ-012 (d456e1d), HJ-008 (440686a), HJ-009 (2179c56), HJ-029 (2d6bfac), HJ-030/031 (3bddbe6), HJ-033 (502dbd8). Többi „2”: HJ-055 (4e5a0b8, a felhasználó döntése: ideiglenes keret-ellenőrzés), HJ-001/015 (8f158b8), HJ-016/018/019 (e53209d), HJ-017 (8871b4e), HJ-024/025 (8a764dc), HJ-026/027/028 (814df3d; a HJ-028 élő ellenőrzése hátra), HJ-032 (36af8fe). S3 (a felhasználó kérésére a javasolt fázistól függetlenül): HJ-034 (a070a53), HJ-035 (ea8d573), HJ-036 (fc78b61), HJ-037/038 (11fc9cb), HJ-039 (d6b6539, a gyanú igazolva), HJ-040/041 (fb1b3e6), HJ-042 (bd57b68), HJ-044 (48cb811), HJ-045 (66a6bf4), HJ-046 (7fa4b6f), HJ-048/049 (e85022d), HJ-050 (680aa02). A felületi bejárás S3-ai: HJ-056/057/063/069 (22aeccb), HJ-059/060 (f567afb), HJ-061 (1843e25), HJ-062 (f0a1522), HJ-064 (37413a9), HJ-065 (a6937a2), HJ-066/067 (28159e0), HJ-068 (f4afa38), HJ-070 (fd3eeba, a felhasználó döntése: kimarad az importból). A standby új modellje (HJ-072, 2181256, a felhasználó döntése 2026-12-05) a HJ-010-et és a HJ-013-at is megszüntette. Hátra a „3+” jelű S2-k (011, 014, 020, 021, 022, 023): a motor átalakítása közben vagy után; az S3-ból a HJ-043 (élő ellenőrzés a FlightLoggerben); a HJ-047 elvetve (a felhasználó döntése: a NOV-07 a koncepcióban „Elvetve”) |
| 3. Motor-pipeline | 3.0 kész (2026-12-05): árnyékfutás a DEV-ben; 3.1 kész (2026-12-05): `PlanEnv`, `PlanState`; 3.2 kész (2026-12-05): `helpers.ts`; 3.3 kész (2026-12-05): a szakaszok a `stages/` alatt, a `plan.ts` 122 sor; 3.4 kész (2026-12-05): a helyek csak műveletekkel írhatók, az invariánsok minden szakasz után ellenőrizve (tesztek, DEV-jelvény), sértés nincs; 3.5 kész (2026-12-05): szakaszonkénti egységtesztek (49, `tests/core/engine/stages/`), feltárva a HJ-071; 3.6 kész (2026-12-05): lépésnapló (`pipeline/trace.ts`, `traceMismatch` invariáns, DEV „Lépésnapló” gomb). **A fázis kész, mérföldkő (2026-12-05):** a `plan.ts` 132 sor, csak a szakaszok sorrendje; a leghosszabb szakasz a `greedy.ts` (175 sor); az aranyminta azonos (1522 hívás); a futásidő a HEAD-del felváltva mérve változatlan; a háló próbája 9/10-et kap el, mint kiinduláskor (csak az ismert hiány, a kizáró kód súlya csúszik át; a próba 5171bbb óta az élő motort rontja, nem az `engineLegacy`-t) | befagyasztott motor: `motor-elotte` címke (0aa4b88), `src/core/engineLegacy/`; árnyékszál és jelvény: `src/renderer/src/shadow/`, `@dev-tools/shadow` (a 4.11-ben törölve; a `motor-elotte` címke megmaradt). Futásidő: a kiinduló 4,8 mp-et a gép most egyik változattal sem hozza (terhelés): 2026-12-05-én a `refaktor-alap` 7,6, a `motor-elotte` 7,6, a 3.1 7,4 mp, a 3.3 6,7 mp (a 3.2 végén ugyanakkor 7,4) – a lépések összevetése ugyanakkor mért HEAD-del történik |
| 4. PlanningContext | 4.1 kész (2026-12-05): típusok és tiszta segédek a `context/` alatt (`types.ts`, `hardCodes.ts`, `format.ts`), a `context.ts` 1781 sorról 1629 sorra fogyott; 4.2 kész (2026-12-05): naptár (`context/calendar.ts`), a `context.ts` 1552 sor; 4.3 kész (2026-12-05): törzsadat (`context/catalog.ts`), 1486 sor; 4.4 kész (2026-12-05): időjárás (`context/weather.ts`), 1385 sor; 4.5 kész (2026-12-05): FlightLogger-foglalások (`context/existing.ts`), 1311 sor; 4.6 kész (2026-12-05): limitek (`context/limits.ts`), 1144 sor; 4.7 kész (2026-12-05): gépóra-keret (`context/aircraftBudget.ts`), 1071 sor; 4.8 kész (2026-12-05): foglaltság (`context/occupancy.ts`), 880 sor; 4.9 kész (2026-12-05): kiértékelés (`context/evaluate.ts`, 548 sor), majd a jelöltek gyorsítótára és a helykeresés (`context/candidates.ts`, `context/slotSearch.ts`), 447 sor; 4.10 kész (2026-12-05): a hívók a részeket használják, a homlokzat 236 sor; 4.11 kész (2026-12-05): a befagyasztott motor és a DEV árnyékszál törölve. **A fázis kész, mérföldkő (2026-12-05):** 12 rész, a leghosszabb az `evaluate.ts` (416 sor); aranyminta azonos (1528 hívás); golden:proba 9/10, mint kiinduláskor | a lépések: 4.1–4.11 a fázis leírásában |
| 5. Felület | 5.0 kész (2026-12-05): felületi háló (`tests/ui/`, 8 teszt, 43 pillanatkép, 455 motorhívás a manifestben); 5.1 kész (2026-12-05): a `state.tsx` típusai, kontextusa, órája és tiszta segédei a `state/` alatt (867 → 697 sor), a területi határok és az effektek sorrendje (E1–E21) rögzítve; 5.2 kész (2026-12-05): `useSettingsStore`; 5.3 kész (2026-12-05): `useWeekPlanStore`, `useWeekPlanSync`; 5.4 kész (2026-12-05): `useDataLoader`; 5.5 kész (2026-12-05): `usePlannerWorker`, `usePlanning`; 5.6 kész (2026-12-05): `useRouteWeather`, `useWeekWatch`, `useBackgroundWatch` – a `state.tsx` bontása kész (867 → 156 sor); 5.7 kész (2026-12-05): `RecordingList` 1330 → 316 sor, `screens/recording/` (HJ-073); 5.8 kész (2026-12-05): `settingsEditors` → `components/settings/` (10 modul); 5.9 kész (2026-12-05): `DraftView` 960 → 301 sor, `screens/draft/`. **A fázis kész, mérföldkő (2026-12-05):** a `state.tsx` 13 hookra és modulra, a három nagy képernyő részekre bontva; aranyminta azonos (1983 hívás), a felületi háló pillanatképei változatlanok, golden:proba 9/10, mint kiinduláskor | a lépések: 5.0–5.10 a fázis leírásában |
| 6. Főfolyamat | 6.0 kész (2026-12-05): frissítési háló (`tests/main/data/refreshNet.test.ts`, 37 forgatókönyv, a próbán 13/14); 6.1 kész (2026-12-05): 81 `catch` besorolva, 4 csendes hiba (HJ-074–HJ-077); 6.2 kész (2026-12-05): `refresh.ts` 591 → 385 sor, 4 rész a `data/refresh/` alatt; 6.3 kész (2026-12-05): `refreshLive` vezérlő, szakaszok a `start.ts`-ben és a `week.ts`-ben, `refresh.ts` 135 sor; 6.4 kész (2026-12-05): a szándékosan elnyelt hibák az `ignoredErrors` segéden át (ESLint-szabállyal), a frissítés IPC-logikája a `refreshRunner`-ben, tesztelve; 6.5 kész (2026-12-06): HJ-074, HJ-075 javítva (`e7b0080`), HJ-076 javítva (`d292732`), HJ-077 javítva (`50808f6`), HJ-073 javítva (`6b4ae09`); 6.6 kész (2026-12-06). **A fázis kész, mérföldkő (2026-12-06):** a `refresh.ts` 591 → 142 sor (vezérlő), 7 rész a `data/refresh/` alatt, a frissítés IPC-logikája a tesztelt `refreshRunner`-ben; 81 `catch` besorolva, a szándékosan elnyelt hibák megnevezett okkal (ESLint-szabály); 5 hiba javítva (HJ-073–HJ-077); golden:proba 9/10, mint kiinduláskor; a frissítési háló próbája 20/28 (+2 a célzott tesztekben), a 6.0-hoz képest veszteség nélkül; nyolc új forgatókönyvvel 28/28 (`npm run refresh:proba`) | a lépések: 6.0–6.6 a fázis leírásában; a 6.5 javításainak sorrendje a felhasználó döntése |
| 7. Zárás | kész (2026-12-06), mérföldkő: a lépések 7.0–7.5 a fázis leírásában; 7.0 kész (2026-12-06): kódátnézés, HJ-078 (S4), HJ-079 (S3); 7.1 kész (2026-12-06): a követelmény-lefedettség nem romlott (89 → 94 teljesen lefedett), a FLI-19 jelölve; 7.2 kész (2026-12-06): HJ-079 javítva (`2628166`), HJ-078 javítva (`4268961`); 7.3 kész (2026-12-06): CLAUDE.md „Felépítés”, koncepció 7.1 és 13.2, lezárás; 7.4 kész (2026-12-06): a Claude Docs-beli koncepció szinkronban; 7.5 kész (2026-12-06): golden:proba 9/10, refresh:proba 28/28, minden háló zöld, a futásidő a kiindulásnál kb. 12%-kal kisebb (felváltva mérve) | a 7.2 javításainak sorrendje a felhasználó döntése |

## Eszközök

**A projekt saját skilljei** (`.claude/skills/fb-*`, a repóban):

| Parancs | Mire való |
|---|---|
| `/fb-refaktor [lépés]` | A terv következő (vagy megadott) refaktor-lépése, aranyminta-ellenőrzéssel, egy commitban. |
| `/fb-hibavadaszat <terület>` | Egy modul vagy funkció szisztematikus átvizsgálása; bizonyító teszt + hibajegy, javítás nélkül. |
| `/fb-hibajavitas <HJ-xxx vagy leírás>` | Egy hiba javítása: piros teszt → javítás → aranyminta-eltérések indoklása. |
| `/fb-ux [képernyő]` | A felület bejárása a böngészős előnézetben, UX-hibák a hibajegyzékbe. |
| `/fb-szalak` | Elvarratlan szálak: követelmény-nyomkövetés, félbehagyott funkciók, halott kód. |

**Beépített Claude Code-eszközök:**

- **Tervező mód** (Shift+Tab): nagyobb lépés előtt Claude előbb tervet ír, és csak jóváhagyás után módosít.
- `/code-review` – hibakereső átnézés a módosításokra (fázis végén `high`), `/simplify` – egyszerűsítés,
  `/security-review` – biztonsági átnézés (a 6. fázisban fontos).
- **Külön munkafa (worktree):** kockázatos kísérlet külön ágon, a `dev` érintetlen marad.

**Ajánlott bővítmények** (a claude.ai bővítménykatalógusából, nem kötelezők):

- *Superpowers* – `systematic-debugging`, `test-driven-development`, `verification-before-completion`,
  `writing-plans`: fegyelmezett hibakeresés és „csak bizonyítékkal kész”.
- *pr-review-toolkit* (Anthropic) – `silent-failure-hunter` (elnyelt hibák), `type-design-analyzer`,
  `pr-test-analyzer`, `code-simplifier`: pont a feltárás és a refaktor átnézéséhez.
- *feature-dev* (Anthropic) – `code-explorer` és `code-architect` ügynök: a 3–4. fázis szerkezeti tervezéséhez.
