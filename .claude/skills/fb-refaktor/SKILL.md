---
name: fb-refaktor
description: A Foglalástervező refaktor-tervének (docs/refaktor-terv.md) következő vagy megadott lépése – viselkedés-megőrző átalakítás (függvény kiemelése, áthelyezése, paraméterobjektum) aranymintás ellenőrzéssel, kis commitokban. Akkor használd, ha a felhasználó a refaktor folytatását, egy refaktor-lépést, a motor pipeline-ná alakítását, a PlanningContext vagy a state.tsx szétbontását kéri.
argument-hint: "[lépés, pl. 3.2 – üresen: a következő nyitott lépés]"
---

# Biztonságos refaktor-lépés

Kért lépés: $ARGUMENTS (ha üres: a `docs/refaktor-terv.md` Haladás táblájának következő nyitott lépése).

A cél egyetlen, viselkedés-megőrző lépés, amely után a program **pontosan ugyanazt csinálja**, mint előtte.
Ha a lépés közben hibát találsz, **ne javítsd** benne: vedd fel a `docs/hibajegyzek.md`-be, és folytasd.

## 1. Helyzet

1. Olvasd el a `docs/refaktor-terv.md`-t (aranyszabályok, a lépés leírása, Haladás) és a `docs/hibajegyzek.md`-t.
2. `git status` tiszta, az ág `dev`. Ha nem tiszta: állj meg, kérdezd meg a felhasználót.
3. **Kapu:** ha a lépés a motort (`src/core/engine/`, `src/core/draft/`, `src/core/limits/`) érinti, és a 0. fázis
   (aranyminták) nincs kész, állj meg, és mondd meg, hogy előbb a háló kell.
4. Kiinduló ellenőrzés: `npm test`. Ha piros, állj meg: piros alapra nem építünk.

## 2. A lépés meghatározása

Írd le 2–4 mondatban: mi kerül hova, milyen új típus vagy fájl jön létre, és **mi nem változhat**. Ha a lépés
várhatóan kb. 300 módosított sornál nagyobb, bontsd kisebbekre, és a tervben is írd át. Tervező módban várd meg a
jóváhagyást; különben haladj.

## 3. Végrehajtás – csak mechanikus átalakítás

Megengedett: függvény vagy típus kiemelése és áthelyezése, átnevezés, paraméterobjektum bevezetése, belső függvény
modulszintre emelése (a használt állapot paraméterként), import átrendezése.

**Tilos refaktor-lépésben** (ezek mind viselkedésváltozások):

- feltétel, határérték, konstans, alapérték (`??`, `||`) megváltoztatása;
- rendezés vagy összehasonlító (`localeCompare`, `sort`) cseréje;
- **`Map`/`Set` beszúrási sorrendjének** megváltozása – a motor kimenete a bejárási sorrendtől függ;
- a `PlanningContext` hívási sorrendjének változása (állapotot és gyorsítótárat tart);
- lebegőpontos műveletek sorrendjének átrendezése (összegzés másik sorrendben más eredményt adhat);
- `Date.now()`, `Math.random()` vagy más rejtett bemenet behozása a `src/core/` alá;
- „ha már itt vagyok” javítások és egyszerűsítések.

Belső függvény kiemelésekor figyelj: ha egy `let` változót zárt be, azt állapotobjektumon át kell elérnie, nem
értékmásolaton át.

## 4. Ellenőrzés

1. `npm run typecheck`, `npm run lint`, `npm test`.
2. **Az aranyminta bájtra azonos** (`tests/golden/README.md`): a teljes `npm test` zöld, és a
   `tests/golden/manifest.json` nem változott. `npm run golden:update` refaktor-lépésben **tilos**. Ugyanez érvényes a
   felületi háló (`tests/ui/__snapshots__/`, `npm run ui:update` tilos) és a frissítési háló
   (`tests/main/data/__snapshots__/refreshNet.test.ts.snap`, `npm run refresh:update` tilos) pillanatképeire. Ha a háló eltérést
   jelez, a lépés megváltoztatta a viselkedést: `npm run golden:diff` megmutatja, melyik hívás melyik mezője tér el
   (gyakran sorrend), és az átalakítást kell javítani. Ha nem találod gyorsan: `git restore` a lépés fájljaira, és
   kisebb lépéssel próbáld újra.
3. `npm run perf:check`: a futásidő a kereten belül van (legfeljebb +20% a kiindulóhoz képest).
   Fázis végén `npm run golden:proba` is: a háló ugyanannyi szándékos hibát kap el, mint kiinduláskor. Ha a fázis a
   frissítést (`src/main/data/refresh*`) érintette, `npm run refresh:proba` is (mindet el kell kapnia).
4. Ha a lépés új modult hozott létre, a `src/core/` szabályai (nincs Electron, fájl, hálózat) érvényesek rá; az
   ESLint ezt ellenőrzi.

## 5. Lezárás

1. Frissítsd a Haladás táblát (és ha a lépés változott, a lépés leírását) a `docs/refaktor-terv.md`-ben.
2. Commit: `Refaktor: <mit hova> (<lépésszám>)`, a leírásban egy mondat arról, miért viselkedés-megőrző.
3. A CLAUDE.md munkamenete szerint push a `dev`-re.
4. Ha ezzel egy fázis végére értél: **mérföldkő**, állj meg. Írd le a felhasználónak, mi változott, és mit érdemes
   kipróbálnia a Foglalástervező DEV-ben.
