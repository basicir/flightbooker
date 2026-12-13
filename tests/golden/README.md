# Biztonsági háló: hívásnapló-aranyminta

A refaktor (`docs/refaktor-terv.md`, 0. fázis) biztonsági hálója. Célja, hogy **a motor kimenetének bármilyen
változása azonnal kiderüljön**, akkor is, ha egyetlen meglévő elvárást sem sért.

## Hogyan működik

- A `setup.ts` minden tesztfájl előtt burokba teszi a motor nyilvános belépési pontjait: `plan`,
  `autoResolveDecisions`, `trialPlan`, `withRequests`, `withoutDeferral`, `findOpenings`, `watchWithCapacity`,
  `watchCapacity`, `watchWeek`, a `draft/weekPlan` függvényei (a `newRequestId` kivételével), a
  `flImport/importBookings` függvényei és a `checkLimitsWith`.
- Minden **legkülső** hívásnál (a teszt hívja, nem egy másik belépési pont) a bemenet és a kimenet kanonikus
  lenyomata (`canonical.ts`, 64 bites SHA-256) bekerül a naplóba, tesztfájlonként. A belső hívások
  (például `trialPlan` → `plan`) nem számítanak, így a refaktor szabadon átrendezheti őket.
- A futás végén a `globalSetup.ts` összeveti a naplót a `manifest.json`-nal:

| Eset | Teljes futás (`npm test`) | Szűrt futás (egy fájl, `-t`) |
|---|---|---|
| Ugyanarra a bemenetre más kimenet | **hiba** | **hiba** |
| Egy futáson belül ugyanarra a bemenetre más kimenet (nem determinisztikus) | **hiba** | **hiba** |
| Új vagy hiányzó hívás, új vagy elavult tesztfájl | **hiba** | jelzés |

Mivel a teljes tesztsor minden motorhívása a hálóba kerül, a háló lefedettsége a tesztsor lefedettsége
(`npm run test:coverage`). A ritkább ágakat a `tests/core/engine/worlds.test.ts` gazdag véletlen hetei
(`tests/fixtures/randomWorld.ts`) és célzott határesetei érik el.

## Parancsok

| Parancs | Mire |
|---|---|
| `npm test` | Tesztek és a háló ellenőrzése. |
| `npm run golden:diff [-- <commit> [tesztfájl …]]` | Eltérésnél: melyik hívás kimenete, melyik mezőben (`útvonal: régi → új`) tér el a megadott committól (alapból HEAD). Ideiglenes git-munkafában futtatja a régi változatot. |
| `npm run golden:update` | A manifest frissítése. **Csak** szándékos viselkedés-változásnál („Viselkedés: HJ-xxx”) vagy új/módosított tesztnél; refaktor-lépésben tilos. |
| `npm run golden:proba` | A háló próbája: 10 szándékos motorhiba egyenként; mindet el kell kapnia (egy ismert hiány van, lásd a szkriptet). Kb. 3 perc, tiszta `src/` kell hozzá. |
| `npm run ui:update` | A felületi háló pillanatképeinek frissítése (`tests/ui/__snapshots__/`); utána `npm run golden:update`, ha a felület motorhívásai is változtak. A manifesttel azonos szabályok alá esik. |
| `npm run refresh:update` | A frissítési háló pillanatképeinek frissítése (`tests/main/data/__snapshots__/refreshNet.test.ts.snap`). A manifesttel azonos szabályok alá esik. |
| `npm run refresh:proba` | A frissítési háló próbája: 40 szándékos hiba a frissítés kódjában (`src/main/data/refresh.ts`, `refresh/`) egyenként; mindet el kell kapnia. Kb. 10 perc, tiszta `src/main/data` kell hozzá. |
| `npm run perf:check` | Futásidő-keret: a motor legfeljebb 20%-kal lassabb a `perf-baseline.json`-nál (a fejlesztő gépén mérve). Új kiinduló: `PERF_UPDATE=1 npm run perf:check`. |

## Szabályok

- **Refaktor-lépésben** a manifest nem változhat. Ha a háló eltérést jelez, a lépés megváltoztatta a
  viselkedést: `npm run golden:diff`, és az átalakítást kell javítani (vagy visszavonni).
- **Viselkedés-változásnál** (hibajavítás): előbb `npm run golden:diff`, minden eltérés legyen a javítás közvetlen
  következménye; utána `npm run golden:update`, és a commit leírásában az eltérések összefoglalója.
- **Új teszt, amely a motort hívja:** `npm run golden:update` ugyanabban a commitban (különben a teljes futás
  „új hívás” hibát ad).
- Csak szintetikus adat (`tests/fixtures/`); a manifest csak lenyomatokat tartalmaz.

## Felületi háló (`tests/ui/`, refaktor-terv 5.0)

A felület bontásának (5. fázis) hálója. A tesztek jsdom-környezetben a teljes felületet futtatják úgy, ahogy a
`main.tsx` indítja (`AppProvider` + `App`), a böngészős előnézet szintetikus adatával (`browserDemoApi`), és a heti
munkafolyamatot járják be: indulás és Indítópult, hétváltás, Heti igények, Elméletek, Figyelmeztetések, Dilemmák (döntés
és visszavonás; „az ajánlás szerint”), Tervezet (indoklás, mozgatás, elfogadás), Rögzítési lista (automatikus és kézi
import), Beállítások (minden fül, mentés).

- Minden fontos állapotról tömör szöveges pillanatkép készül (`describeDom` a `harness.tsx`-ben: elemek, osztályok,
  aria- és data-attribútumok, űrlapértékek, szöveg). A 100 sornál hosszabb táblázatok csak sorszámmal és lenyomattal
  szerepelnek; eltérésnél a tartalom `describeDom(elem, false)`-szal bontható ki.
- A felület motorhívásai a hívásnaplóba is bekerülnek: ha a bontás után a felület más bemenettel hívja a motort, a
  manifest is jelez.
- **Determinizmus.** Az óra és az időzítők hamisak, a rögzített idő `FIXED_NOW`. A `settle()` 100 ms-os lépésekben
  léptet, amíg a DOM 1 mp-ig nem változik (hosszabb a felület leghosszabb, 500 ms-os késleltetésénél); egy teszt
  legfeljebb 55 mp-et léptethet. A valódi aszinkron betöltést (feladatsor-fájlok, repülőtér-adatbázis) a `beforeAll`
  előre elvégzi. Az igényt felvevő tesztek külön fájlban vannak, fájlonként egy: a `newRequestId` modulszintű
  számláló, és a motor holtversenyben az azonosító szerint dönt, így a tesztek sorrendje számítana.
- A jsdom-ból hiányzó böngésző-API-k (`ResizeObserver`, görgetés) üres pótlást kapnak, a `confirm` mindig „igen”.
  Húzás (pointer capture) jsdom-ban nincs: a Tervezet blokkjai billentyűzettel (Enter, nyilak) mozognak.

Szabályok (a manifesttel azonosak):

- **Refaktor-lépésben** a pillanatképek sem változhatnak; `npm run ui:update` (és `vitest -u`) tilos.
- **Viselkedés-változásnál** minden pillanatkép-eltérést (a vitest kimenete mutatja) egyenként át kell nézni, mindegyik
  a változás közvetlen következménye legyen; utána `npm run ui:update`, szükség esetén `npm run golden:update`, és a
  commit leírásában az eltérések összefoglalója.
- **Új vagy módosított felületi teszt:** `npm run ui:update` és `npm run golden:update` ugyanabban a commitban.

## Frissítési háló (`tests/main/data/refreshNet.test.ts`, refaktor-terv 6.0)

A főfolyamat adatútjának (6. fázis) hálója: a `refreshLive` 50 forgatókönyve a szintetikus FlightLogger-szerverrel
(`tests/fixtures/syntheticFlightLogger.ts`; a teszt a valódi szűrőket is utánozza: időablak, átfedés, `changedAfter`).
Teljes és névjegyzék-mód; jövőbeli, folyamatban lévő, elmúlt, a mostani és egy távoli hét; gyorsítótár nélkül, friss
(1 perces, 3 órás, 3 és 10 napos), elavult és jövőbeli gyorsítótárral, közben módosult elemekkel, az egyéves ablakból
kicsúszó repüléssel, a már nem hozzárendelt növendék haladásával, olvasási és írási hibával; minden rész hibája egyenként (a végzetesek
is); az időjárás-modellek hibái; időzóna-eltérés, kettős szerep, feladatsor.

- A pillanatkép forgatókönyvenként: a kérések (lekérdezés és változók, rendezve: a sorrendjük a párhuzamosság miatt nem
  számít), a részek indítási sorrendje (ebből áll az előrehaladás szövege), a hibák, a csomag részei (darabszám és
  lenyomat; a lenyomat a kulcsok beszúrási sorrendjét is rögzíti, mert a motor bejárja őket) és a mentett gyorsítótárak.
- Az időjárás-modellek emlékezete (`blendedWeather`) modulszintű: a modellhibás forgatókönyvek saját koordinátát kapnak,
  így a futási sorrend nem számít (keverve, `--sequence.shuffle`, is ellenőrizve).
- A háló próbája (2026-12-05): a `refresh.ts` 14 szándékos hibájából 13-at elkap (sorrendek, határértékek, gyorsítótár
  frissessége, egyesítés, hibaüzenetek). Nem kapja el a korábbi foglalások ablakvégének szűrését: ez védekező feltétel,
  valószerű frissítési sorrend nem ér el olyan gyorsítótárat, amely túlnyúlik rajta.
- A 6. fázis végén (2026-12-06) a próba a repóba került (`npm run refresh:proba`, 28 hiba a szétbontott kódban). A 37
  forgatókönyv 20-at kapott el; nyolc új forgatókönyvvel (a gyorsítótárak frissességi határai, az előrejelzés 16 napos
  korlátja, az egyéves ablak, a már nem hozzárendelt növendék, a HJ-074/075 pótlásának szűrői) mind a 28-at.
- 2026-12-13-tól (HJ-086) a próba a takarékos frissítés tesztjeit (`requestSaving.test.ts`, `pastBookings.test.ts`) is futtatja;
  ezek azt is ellenőrzik, hogy a kevesebb kérésből ugyanaz az adat áll össze, mint a teljes letöltésből.

Szabályok (a manifesttel azonosak): refaktor-lépésben a pillanatképek nem változhatnak (`npm run refresh:update` tilos);
viselkedés-változásnál minden eltérést egyenként át kell nézni, és a commit leírásában összefoglalni.
