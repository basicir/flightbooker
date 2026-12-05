---
name: fb-hibajavitas
description: Egy Foglalástervező-hiba javítása tesztvezérelten – a hibajegyzék egy tétele (HJ-xxx) vagy a felhasználó által leírt hiba. Előbb a gyökérok és egy piros teszt, aztán a legkisebb javítás a megfelelő rétegben, végül az aranyminta-eltérések egyenkénti indoklása, külön „Viselkedés:” commitban. Akkor használd, ha a felhasználó hibát jelent vagy egy hibajegy javítását kéri.
argument-hint: "<HJ-azonosító, vagy a hiba leírása: hol, mit csináltam, mit vártam, mi történt>"
---

# Hibajavítás

Hiba: $ARGUMENTS

## 1. Megértés

- Ha HJ-azonosító: olvasd el a bejegyzést a `docs/hibajegyzek.md`-ben és a bizonyító tesztet.
- Ha leírás: ha hiányzik belőle, hol (képernyő), mit csinált, mit várt és mi történt, **kérdezz rá** (a sablon a
  `docs/claude-promptok.md`-ben van), mielőtt a kódba nyúlsz. Vegyél fel neki HJ-bejegyzést.
- A FlightLogger API-t ne hívd. Ha valódi adat kell, kérd a felhasználótól az `npm run lekeres` kitakart kimenetét.

## 2. Gyökérok

1. Kövesd az adatot a felülettől a motorig (vagy fordítva), amíg meg nem találod az első helyet, ahol rossz lesz.
2. Fogalmazz meg hipotézist, és bizonyítsd (teszt, célzott futtatás), mielőtt javítasz. Tünetet ne foltozz.
3. Nézd meg, máshol is előfordul-e ugyanez a minta (`grep`); ha igen, az külön HJ-bejegyzés, ne ebben javítsd.

## 3. Piros teszt

Szintetikus adattal írj tesztet, amely **a hiba miatt** bukik el (vagy fordítsd az `it.fails`-t `it`-re). Futtasd,
és nézd meg, hogy tényleg a várt okból piros.

## 4. Javítás

- A legkisebb változás, amely a tesztet zöldre váltja, **a megfelelő rétegben**: a szabály a `src/core/`-ba
  tartozik, nem a felületbe kerülő kerülőút.
- Refaktor ebben a commitban nincs (az külön `/fb-refaktor` lépés).
- Ha a javítás egy koncepcióbeli szabályt változtat vagy pontosít, frissítsd a `docs/koncepcio.md` követelményét, és
  szólj, hogy a Claude Docs-beli példányt is szinkronizálni kell.

## 5. Ellenőrzés és aranyminták

1. `npm run typecheck`, `npm run lint`, `npm test`.
2. Ha az aranyminta eltérést jelez: `npm run golden:diff` (mezőnként mutatja, mi változott a HEAD-hez képest). Nézd
   át **mindegyik** eltérést: mindegyiknek a javítás közvetlen következményének kell lennie (írd le egy mondatban,
   miért). Ha van megmagyarázhatatlan eltérés, állj meg és jelezd.
3. Ha a felületi háló (`tests/ui/`) pillanatképe tér el: ugyanígy nézd át egyenként (a vitest kimenete mutatja; a
   lenyomattal rövidített táblázat `describeDom(elem, false)`-szal bontható ki), majd `npm run ui:update`. A frissítési
   háló (`tests/main/data/refreshNet.test.ts`) eltérésénél ugyanígy, majd `npm run refresh:update`.
4. Csak ezután frissítsd az aranymintát: `npm run golden:update`, majd `npm test` (teljes futás, zöld), és a
   `git diff tests/golden/manifest.json` csak a várt tesztfájlok sorait érintse.

## 6. Lezárás

1. A hibajegyzékben: állapot `javítva (<commit>)`.
2. Commit: `Viselkedés: HJ-xxx – <egy mondat>`; a leírásban az aranyminta-eltérések összefoglalója.
3. A CLAUDE.md munkamenete szerint push a `dev`-re.
4. A felhasználónak: mi volt a hiba oka, mit változtattál, és **mit próbáljon ki a Foglalástervező DEV-ben**,
   amikor frissült.
