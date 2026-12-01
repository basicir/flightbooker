---
name: fb-ux
description: A Foglalástervező felületének bejárása a böngészős előnézetben (npm run dev:web, szintetikus adat) – az oktató heti munkafolyamata, képernyőnként a fő teendő, töltés/üres/hiba állapotok, visszajelzés, szövegek és terminológia, következetesség, billentyűzet, ablakméret, konzolhibák. Az eredmény képernyőképpel a hibajegyzékbe kerül; kódot nem javít. Akkor használd, ha a felhasználó a felület, egy képernyő vagy egy munkafolyamat átnézését, UX-hibák keresését kéri.
argument-hint: "[képernyő vagy munkafolyamat – üresen: a teljes heti munkafolyamat]"
---

# Felület-bejárás

Terület: $ARGUMENTS (ha üres: a teljes heti munkafolyamat).

## 1. Előkészítés

1. Indítsd az előnézetet a beépített böngészőben: `preview_start` a `felulet-bemutato` névvel (`.claude/launch.json`,
   `npm run dev:web`, 5199-es port). Ha a launch.json hiányzik, hozd létre ugyanígy.
2. Az előnézet a `src/renderer/src/browserDemo/` szintetikus adatával fut; az Electron-függő részek (titkok,
   frissítés, karbantartási fotó) ott nem vagy csak részben működnek – ezt ne vedd fel hibának, hanem jelöld
   „csak az appban ellenőrizhető”-nek.
3. Olvasd el a súgó (`src/renderer/src/help/helpContent.ts`) idevágó részét: amit a súgó ígér, annak a felületen is
   így kell lennie.

## 2. A munkafolyamat

Az oktató tipikus hete, ebben a sorrendben járd be: Indítópult (frissítés, figyelmeztetések) → Heti igények
(felvétel, módosítás, elsőbbség, csapatok) → Tervezet (napok, gépek, indoklás) → Dilemma-varázsló (ajánlás, pro-kontra,
„a többit döntse el a rendszer”) → Rögzítési lista (FlightLogger-import) → Figyelmeztetések → Elméletek →
Beállítások. Az első indítás (FirstSetup) külön.

## 3. Képernyőnként

- **Fő teendő:** egy pillantásra látszik, mit kell itt csinálni? Egy elsődleges gomb van?
- **Állapotok:** töltés, üres (nincs igény, nincs adat), hiba (frissítés nem sikerült), részleges adat, nagyon sok
  tétel (görgetés, teljesítmény).
- **Visszajelzés:** minden művelet után látszik az eredmény; visszavonható, ami visszavonható; megerősítést kér,
  ami nem.
- **Szövegek:** magyar, következetes fogalmak (igény, foglalás, tervezet, dilemma, rögzítés, halasztás), nincs angol
  maradvány, belső azonosító vagy fejlesztői szöveg; a figyelmeztetés megmondja, mit tegyen az oktató.
- **Következetesség:** ugyanaz a fogalom mindenhol ugyanúgy néz ki és ugyanott van; gombsorrend, színek jelentése.
- **Billentyűzet és fókusz:** Tab-sorrend, Enter/Escape a párbeszédablakokban, ⌘V beillesztés az Indítópulton.
- **Ablakméret:** kis laptop (1280×800) és nagy képernyő; nincs levágott szöveg vagy vízszintes görgetés.
- **Konzol:** `read_console_messages` – hibák és React-figyelmeztetések.

Bizonyíték: képernyőkép (`computer` screenshot) és `read_page`. A képernyőképen csak szintetikus adat látszik.

## 4. Jegyzés

HJ-bejegyzés a `docs/hibajegyzek.md`-be: terület `felület/<képernyő>`, súlyosság S2 (elakad, félrevezet) vagy S3
(zavaró), „Mi a hiba” az oktató szemszögéből, bizonyíték (mit kell kattintani, hogy előjöjjön), és **konkrét**
javaslat (mi legyen a szöveg, hova kerüljön a gomb). A szakmai szempontokhoz a `ui-ux-pro-max` skill irányelvei is
használhatók.

## 5. Zárás

Commit: `Feltárás: felület – <terület> (HJ-xxx–HJ-yyy)`, push a `dev`-re a CLAUDE.md szerint. A felhasználónak a
legfontosabb észrevételek képernyőképpel, és a kérdés, mit javítsunk. Kódot ne javíts, amíg nem kéri.
