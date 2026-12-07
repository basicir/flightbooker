# Csapatórák elosztása a héten – terv (2026-12-07)

## Miért

Egy valódi héten két növendék öt egymás utáni szimulátoros csapatórája (IV/1.S–5.S, közös briefing) így alakult: hétfőn
és kedden nem volt semmi, szerdán kettő (a növendéknek két 3,5 órás alkalom egy napon), csütörtökön és pénteken egy-egy
este, az ötödik kimaradt. Az oktató célja: **egy növendéknek lehetőleg ne legyen két órája egy napon**, és a sorban
egymást követő órák férjenek be a hétbe.

Két feltárt motorhiba (HJ-080, HJ-081) és egy hiányzó szempont okozza:

- HJ-080: a csapatok az azonosítójuk szerint kerülnek sorra, nem a feladatsor (ELS-05) szerint.
- HJ-081: a sorban korábbi csapat a hét legjobb pontú helyére kerül előrenézés nélkül; utána a későbbieknek nem marad hely.
- A pontozásban nincs olyan szempont, amely a növendék napi két óráját kerülné; csak a napi feladatlimit (alapból 2) köti.

## Célok

1. A csapatok a feladatsor szerinti sorrendben kerülnek helyre (HJ-080).
2. A sorban korábbi csapat olyan helyet kap, amely után a sor további csapatai még elférnek, ha van ilyen (HJ-081).
3. Új súly: **Növendék napi elosztása**. A motor kerüli, hogy egy növendéknek egy napon két órája legyen, de ha máshol
   nincs hely, megengedi (nem kizáró, nem lesz belőle dilemma).
4. Ha a feladatsorrend miatt marad ki csapat, a dilemma ezt nevezze meg.

**Nem cél:** a napi feladatlimit átírása; a kézzel választott feladatok sorrendbe tétele (ELS-05 szerint rájuk nem
vonatkozik); az egyéni (nem csapat) igények előrenézése (külön kérdés, ha előjön); a csapattagok két különböző
szimulátorra osztása.

**Kudarc lenne:** ha a széthúzás miatt több óra maradna ki, mint most; ha a futásidő 20%-nál jobban nő; ha a csapat nélküli
hetek terve (aranyminták) a dupla napok nélkül is megváltozna.

## Megközelítések (a választott: 2.)

1. Csak beállítás: a növendéki napi feladatlimit 1. Azonnali, de minden növendékre és repülésre is hat, és a túllépés
   dilemmát ad. Elvetve.
2. **Új puha súly + a HJ-080/081 javítása.** A dupla nap csak akkor marad, ha nincs más hely. *A felhasználó ezt
   választotta.*
3. Külön szigorú szimulátoros napi limit. Minden szűkös héten kötelező döntést kérne. Elvetve.

## Felépítés

### A. Csapatsorrend (HJ-080) – `pipeline/stages/teamPlacement.ts`

A réteg csapatai között „előbb” viszony: A előbb van B-nél, ha A egy tagja ugyanannak a növendéknek a feladatsorában
(`occupancy.sequenceOf`) korábbi, mint B egy tagja. A `teamOrder` ennek topologikus sorrendje; egyenlőségnél (és körnél,
ami csak hibás adatból jöhet) a mostani rendezés (taglétszám, azonosító).

### B. Előrenézés (HJ-081) – `pipeline/stages/teamPlacement.ts`

Ha egy csapatnak vannak utódai (a sorban utána következő csapatok ugyanabban a rétegben), a jelöltjeit a mostani rendben
(`betterTeamCandidate`) próbálja, és mindegyiknél ideiglenesen elhelyezi az utódokat is a mostani mohó módon. Az a jelölt
nyer, amelyiknél az összes utód elfér; az utódok helye ekkor ez a próbahely marad.

- Vágás: ha egy jelöltnél nem fér el minden utód, a hasonló vagy később végződő jelöltek kimaradnak (a sorrend miatt
  később végződő hely csak kevesebb helyet hagy az utódoknak).
- Legfeljebb 10 próba csapatonként (a futásidő miatt).
- Ha egyik próba sem teljes, a legtöbb utódot elhelyező próba marad, a kimaradók a mostani csapat-dilemmát kapják.

### B2. Keresés a sorba kötött csapatórákra (a felhasználó döntése, 2026-12-07)

A B. előrenézés csak azt biztosítja, hogy a sor minden órája beférjen, azt nem, hogy a legkevesebb dupla nappal (a próbahéten:
hétfő, hétfő, szerda, péntek, péntek). Ezért a sorba kötött csapatórák (a csapat és az utódai) helyét korlátos keresés
választja: először úgy, hogy a sor minden órája más napra kerüljön; ha így nem fér be, legfeljebb egy, aztán két … dupla
nappal. Egy szinten a csapat jelöltjei közül napokként a legjobb (dupla napnál a napon belüli legjobb) jön szóba, rangsor
szerint; a keresés lépésszáma felülről korlátos (a futásidő miatt). Ha a korláton belül nincs megoldás, a B. szerinti
előrenézés marad.

Megvalósítás (`placeChainSpread`, teamPlacement.ts): napon belül legfeljebb 3 jelölt (ha az előbbi a csapattársakkal együtt
nem tiszta), lépéskorlát 60 jelöltlista; csak nem 0 súlynál fut. Dupla nap: a jelölt valamelyik tagjánál a napi elosztás
részpontja 0 (a lánc korábbi órái és a hét többi órája is számít).

### C. Dilemma-szöveg – `teamDilemma`

Ha a tag sorban korábbi vagy későbbi órája már a tervben van, és a csapatnak nincs tiszta helye, az indoklás nevezze meg:
„A feladatsorrend miatt csak a(z) <hely> után kerülhet, utána nincs közös hely.” (A „nincs hely” dilemma `order`
akadályának mintájára.)

### D. Új súly: Növendék napi elosztása

- Azonosító `studentDaySpread`, felirat „Növendék napi elosztása”, magyarázat: „Lehetőleg ne legyen egy növendéknek egy
  napon két órája (repülés vagy szimulátor); ha máshol nincs hely, megengedett.” Alapérték: **70%**.
- Repülésnél és szimulátornál számít. A részpont **0**, ha a növendéknek a jelölt naptári napján már van másik repülése vagy
  szimulátora (a tervben, vagy FlightLogger-foglalásként), különben **1**. Az elmélet nem számít és nem is számol (a
  felhasználó nem kérte; a repülés melletti elmélet bevett).
- **Módosítás a megvalósítás közben (2026-12-07, a felhasználó döntése):** az eredeti terv szerint a dupla nap nélküli
  helynek nem lett volna részpontja (így a pontjuk nem változott volna), 50%-os alapsúllyal. A próbán ez a rossz idő
  illesztését (70%, rossz és jó idejű nap között 0,8 részpont-különbség) 100%-on sem győzte le, ezért minden hely kap
  részpontot, és az alapsúly 70% (erősebb a rossz idő illesztésénél). Ára: minden repülés- és szimulátorjavaslat pontja
  kissé elmozdul.
- Ismert mellékhatás: a mohó elhelyezés a korábban sorra kerülő órákat széthúzza, és zsúfolt héten ez elveheti a későbbi
  órák helyét (a véletlen próbaheteken ~2000 tervből 10-ben 1–2 órával több került „csak figyelmeztetéssel fér be”
  dilemmába, a napi feladatlimit miatt).
- Csapatnál a tagok átlagpontja érvényesül (`evaluateLayout`), így a szerdai második csapat mindkét tagnál levonást kap.
- Beállításfájl-migráció: hiányzó kulcsnál az alapérték (mint az `instructorContinuity`-nél, `config/settings.ts`).
- Felület: a Súlyok fülön új sor (a `CRITERION_LABELS` és `CRITERION_HINTS` alapján), a „Miért ide?” tényezői között
  is megjelenik.
- Koncepció 7.3 táblázata: új sor.

### E. Feladatsorrend döntetlennél (a felhasználó döntése, 2026-12-08)

A kézzel választott feladatok sorrendje nem kötelező (az ezt bevezető HJ-082-t a felhasználó kérésére visszavontuk): ha a
hét helyei fordított sorrendben jobbak, menjen fordítva. Ahol azonban mindegy, a feladatsor döntsön. Megvalósítás: az
elsőbbségi rétegek után az `orderTies` (`pipeline/stages/lectureOrder.ts`) a növendék feladatsorával (`lectureOrder`, a
kézi feladatokkal együtt) ellentétes párokat felcseréli, ha mindkettő a motor elhelyezése, azonos elsőbbségű és azonos
hosszú; csapatnál a teljes csapat cserél (a két csapat növendékei azonosak, és mindegyiknél fordított a sorrend). A csere
után mindegyik tiszta kell legyen, és a pontjuk összege nem csökkenhet.

## Átadás, ellenőrzés

Három külön „Viselkedés:” commit (A+C: HJ-080; B: HJ-081; D: új súly), mindegyiknél:

- a `tests/feltaras/csapat-sorrend.test.ts` megfelelő `it.fails` tesztje `it`-re vált;
- `npm run golden:diff`: minden eltérés indokolt;
- `npm run ui:update` csak a D-nél (Súlyok fül);
- `npm run golden:proba` nem kap el kevesebbet, `npm run perf:check` legfeljebb +20%.

Új teszt a D-hez: két nem csapat-igény ugyanannak a növendéknek, a hét elején egy jó és egy kicsit rosszabb nap; súly
nélkül azonos napra, súllyal külön napokra kerülnek. Ha csak egy nap van, a súly mellett is azonos napra (nincs kimaradás).
Csapatnál: a hiba-hét mintája (öt csapatóra, négy használható nap) mellett legfeljebb egy dupla nap legyen.

## A megvalósítóra hagyva

- Az előrenézés próbája a `placeTeam`/`unplaceTeam` mintáját kövesse (a lépésnapló és az invariánsok ellenőrzik).
- A kiértékelés gyorsítótárát (`ctx.candidates`) ellenőrizni kell: a napi elosztás részpontja a többi elhelyezéstől függ,
  ahogy az oktatói terhelésé is; ugyanúgy kell frissülnie.
- A növendék FlightLogger-szimulátorainak napja: az `existing` jelenleg csak a jövőbeli repüléseket gyűjti növendékenként
  (`futureFlightsOf`), a szimulátorokat ehhez hozzá kell venni.
