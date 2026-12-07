# Csapatórák elosztása – megvalósítási terv

> **Végrehajtás:** a felhasználó jóváhagyta a tervet és az indítást (2026-12-07); a munka ebben a munkamenetben fut,
> feladatonként külön „Viselkedés:” commit.

**Cél:** a közös briefinges csapatórák a feladatsor szerint, előrenézéssel kerüljenek helyre, és egy növendéknek lehetőleg ne
legyen két órája egy napon.

**Felépítés:** a `placeTeamsOf` (`src/core/engine/pipeline/stages/teamPlacement.ts`) sorrendet és előrenézést kap; a
kiértékelés (`src/core/engine/context/evaluate.ts`) új részpontot (`studentDaySpread`).

**Terv:** `docs/csapat-elosztas-terv.md`

## Globális megkötések

- Refaktor és viselkedésváltozás nincs egy commitban; minden aranyminta-eltérés indokolt (`npm run golden:diff`).
- Motort hívó új teszt mellé `npm run golden:update` ugyanabban a commitban.
- `npm run perf:check` legfeljebb +20%; `npm run golden:proba` nem kap el kevesebbet.
- Kódazonosítók angolul, szövegek magyarul. Tesztadat csak szintetikus.

## Review Focus

1. Csapat nélküli hét: a terv bájtra azonos marad (A, B, D). – az aranyminták őrzik.
2. Kör a csapatok „előbb” viszonyában (egy csapat két tagja ellentétes sorrendben): nem akad el, a mostani sorrend jön. – A
   teszt.
3. Előrenézés, ha egyik próba sem teljes: nem marad ideiglenes elhelyezés (invariánsok, lépésnapló). – B teszt.
4. A napi elosztás nem csökkenti az elhelyezett órák számát (csak rangsorol). – D teszt.
5. Régi beállításfájl új súlykulcs nélkül: betöltéskor az alapérték. – D teszt (`tests/core/config/settings.test.ts`).

---

### 1. feladat: Csapatsorrend + dilemma-szöveg (HJ-080)

**Fájlok:** `src/core/engine/pipeline/stages/teamPlacement.ts`; teszt: `tests/feltaras/csapat-sorrend.test.ts`.

**Felület:**
- `orderTeamsBySequence(ctx: PlanningContext, teams: readonly ActiveTeam[]): ActiveTeam[]` (exportált, a
  `teamPlacement.ts`-ben): stabil topologikus rendezés; A < B, ha A egy tagjának indexe ugyanabban a sorban
  (`ctx.occupancy.sequenceOf`) kisebb, mint B egy tagjáé. Körnél a bemenő sorrend dönt.
- `teamDilemma` szövege: ha valamelyik tag sorbeli szomszédja már elhelyezett, és nincs figyelmeztetéses jelölt, a `why`
  „A feladatsorrend miatt csak <hely> után (előtt) kerülhet, és ott nincs közös hely.”

- [ ] HJ-080 teszt `it.fails` → `it`; új teszt: két csapat körkörös sorrendje (n1: a1<a2, n2: b2<b1, a1&b1 egy csapatban,
      a2&b2 a másikban) – a terv elkészül, nincs kivétel.
- [ ] Futtatás: piros.
- [ ] Megvalósítás; futtatás: zöld; teljes tesztsor, golden:diff indoklás, commit „Viselkedés: HJ-080 – …”.

### 2. feladat: Előrenézés (HJ-081)

**Fájlok:** `src/core/engine/pipeline/stages/teamPlacement.ts`; teszt: `tests/feltaras/csapat-sorrend.test.ts`.

**Felület:**
- `successorsOf(team, ordered)`: a rendezett listában utána álló, még el nem helyezett csapatok, amelyek (közvetve)
  sorbeli utódai.
- Próba egy jelöltre: `placeTeam` (tiszta kell), majd az utódok sorban a mostani mohó módon (`bestClean`: legfeljebb 5
  tiszta jelölt `placeTeam`-mel). Teljes siker → `keepTeam` a csapatra és az utódokra; különben minden visszavéve.
- Vágás: a sikertelen próba végénél nem korábban végződő jelöltek kimaradnak; legfeljebb `LOOKAHEAD_ATTEMPTS = 10` próba.
- Nincs teljes próba → a legtöbb utódot elhelyező próba jelöltje marad (csak a csapat), az utódok a saját körükben.

- [ ] HJ-081 teszt `it.fails` → `it`; új teszt: ha a hét túl szűk (két nap, három csapat), a két első csapat elhelyezve, a
      harmadik dilemmát kap, és a dilemma szövege a feladatsorrendet nevezi meg.
- [ ] Piros → megvalósítás → zöld; teljes tesztsor, golden:diff, perf:check, golden:proba; commit „Viselkedés: HJ-081 – …”.

### 3. feladat: Növendék napi elosztása (új súly)

**Fájlok:** `src/core/model/criteria.ts` (`studentDaySpread`, felirat, magyarázat), `src/core/config/defaults.ts` (50),
`src/core/config/settings.ts` (migráció), `src/core/engine/scoring.ts` (flight és simulator kritériumlistája),
`src/core/engine/context/existing.ts` (`hasLessonOn(studentId, date, ignored)` a FlightLogger repülés- és
szimulátorfoglalásaira), `src/core/engine/context/occupancy.ts` vagy `evaluate.ts` (a tervbeli órák a napon),
`docs/koncepcio.md` 7.3; teszt: `tests/core/engine/studentDaySpread.test.ts`, `tests/core/config/settings.test.ts`.

**Részpont:** repülésnél és szimulátornál 0, ha a növendéknek a jelölt napján (a `times.startMs` helyi napja) van másik
nem standby repülése vagy szimulátora a tervben, vagy FlightLogger-foglalása gépen vagy szimulátoron; különben nincs
részpont.

- [ ] Tesztek: két szimulátoros igény ugyanannak a növendéknek, egy nap kissé jobb (rossz idő): súly 0 mellett egy napra,
      alapsúllyal külön napra; egyetlen használható nap mellett mindkettő elhelyezve. Régi beállításfájl → `50`.
- [ ] Piros → megvalósítás → zöld; `npm run ui:update` (Súlyok fül); golden:diff indoklás; commit „Viselkedés: …”.
- [ ] Végén: typecheck, lint, teljes test; push a `dev`-re; hibajegyzék HJ-080/081 állapota „javítva”.
