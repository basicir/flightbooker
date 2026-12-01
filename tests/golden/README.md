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
| `npm run perf:check` | Futásidő-keret: a motor legfeljebb 20%-kal lassabb a `perf-baseline.json`-nál (a fejlesztő gépén mérve). Új kiinduló: `PERF_UPDATE=1 npm run perf:check`. |

## Szabályok

- **Refaktor-lépésben** a manifest nem változhat. Ha a háló eltérést jelez, a lépés megváltoztatta a
  viselkedést: `npm run golden:diff`, és az átalakítást kell javítani (vagy visszavonni).
- **Viselkedés-változásnál** (hibajavítás): előbb `npm run golden:diff`, minden eltérés legyen a javítás közvetlen
  következménye; utána `npm run golden:update`, és a commit leírásában az eltérések összefoglalója.
- **Új teszt, amely a motort hívja:** `npm run golden:update` ugyanabban a commitban (különben a teljes futás
  „új hívás” hibát ad).
- Csak szintetikus adat (`tests/fixtures/`); a manifest csak lenyomatokat tartalmaz.
