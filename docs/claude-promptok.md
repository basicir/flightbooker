# Promptok és sablonok a Claude Code-hoz

Másold be, és töltsd ki a `<…>` részeket. A háttér (a terv, a szabályok, a hibajegyzék) a repóban van, ezért a
prompt lehet rövid: elég megmondani, **melyik lépésnél tartunk** és **mi a cél**.

## Általános elvek

- **Egy munkamenet = egy téma.** Ha új, független dologba kezdesz, nyiss új munkamenetet; így a régi beszélgetés
  nem keveredik bele.
- **Nevezd meg a lépést:** „a refaktor-terv 3.2 lépése”, „HJ-014”, „az 1. fázis, limitek”. Ez minden félreértést
  megelőz.
- **Nagyobb lépés előtt tervező mód** (Shift+Tab): Claude előbb leírja, mit fog csinálni, és csak a jóváhagyásod
  után módosít.
- **Ne kérd egyszerre, hogy „javíts ki mindent”.** Előbb feltárás (jegyzék), aztán te döntesz a sorrendről, aztán
  egyenként javítás. Így minden lépés visszakövethető és visszavonható.
- **A „kész” bizonyíték, nem kijelentés:** zöld ellenőrzések, aranyminták, a DEV-ben kipróbált működés.

## Munkamenet indítása (bármelyik fázisban)

```
Folytatjuk a refaktort (docs/refaktor-terv.md). Nézd meg a Haladás táblát és a docs/hibajegyzek.md-t,
futtasd le az ellenőrzéseket, és mondd meg, hol tartunk és mi a következő lépés. Még ne módosíts.
```

## 0. fázis – biztonsági háló

```
Kezdjük a refaktor-terv 0. fázisát (biztonsági háló). Tervező módban írd le, pontosan milyen
aranyminta-teszteket készítesz (melyik függvény, hány hét, milyen döntési útvonalak, hova kerülnek a
fájlok), és hogyan bizonyítod, hogy a háló tényleg elkapja a változást. A lefedettségmérő függőségről
(@vitest/coverage-v8) kérdezz, mielőtt felveszed.
```

## 1. fázis – feltárás

Egy terület átvizsgálása:

```
/fb-hibavadaszat <terület, pl. src/core/engine/bookingLink.ts – a FlightLogger-foglalások párosítása>
```

Ha konkrét gyanúd van:

```
/fb-hibavadaszat <terület>
Különösen ezt nézd: <pl. „ha egy növendéknek két azonos feladatú igénye van, és a FlightLoggerben csak
egy foglalás van, melyik párosodik?”>
```

Elvarratlan szálak és a felület:

```
/fb-szalak
```

```
/fb-ux <képernyő vagy munkafolyamat, pl. „heti munkafolyamat: frissítés → igények → tervezet → dilemmák →
rögzítés”>
```

A feltárás végén:

```
Foglald össze a hibajegyzéket súlyosság szerint, és javasolj sorrendet: mi kerüljön a refaktor elé (2. fázis),
mi utána, és mit vetnél el. Én döntök.
```

## 2. fázis – hibajavítás

```
/fb-hibajavitas HJ-<szám>
```

## 3–6. fázis – refaktor

```
/fb-refaktor
```

vagy egy megadott lépés:

```
/fb-refaktor 3.3 – a 2. szakasz (fix időpontok) kiköltöztetése
```

Szerkezeti döntés előtt (pl. a `PlanState` felülete):

```
Tervező módban: mutass két lehetséges felületet a <PlanState / PlanningContext szétbontása / state.tsx
szétbontása> számára, mindkettőnek az előnyeivel, a kockázataival és azzal, hogy hány lépésben vezethető be
úgy, hogy az aranyminták közben azonosak maradnak. Ajánlj egyet.
```

## Hibabejelentés (amikor a programban látsz valamit)

```
/fb-hibajavitas
Hol: <képernyő, pl. Tervezet, kedd>
Mit csináltam: <lépések, pl. 1. frissítés 2. a dilemmánál a második lehetőséget választottam 3. …>
Mit vártam: <…>
Mi történt: <…>
Mindig előjön? <igen / néha / egyszer>
Verzió: <a Beállítások → Frissítés alatt, pl. 0.1.3-dev.12>
Melléklet: <képernyőkép, vagy az `npm run lekeres` kitakart kimenete – név, e-mail, komment nélkül>
```

Ha valódi adat nélkül nem reprodukálható, Claude szintetikus hetet épít belőle (`tests/fixtures/`); a valódi
adat nem kerül a repóba.

## UX-észrevétel

```
UX-észrevétel a <képernyő> képernyőn: <mi zavar, pl. „nem látszik, hogy a mentés megtörtént”>.
Vedd fel a hibajegyzékbe (S3), javasolj 2 megoldást képernyőképpel a böngészős előnézetből, és még ne
javítsd.
```

## Új funkció vagy szabály (hogy ne legyen belőle spagetti)

```
Új igény: <mit szeretnék, kinek, milyen helyzetben>.
Előbb nézd meg, melyik meglévő követelményhez és motorszakaszhoz tartozik, és írj rá követelményt a
koncepció megfelelő fejezetébe (új azonosítóval). Tervező módban mutasd meg, melyik szakaszba kerül, mi
változik az aranymintákban, és milyen teszt bizonyítja. Csak jóváhagyás után kódolj.
```

## Ha valami elromlott

```
A legutóbbi lépés óta <mi romlott el>. Ne javítgasd vakon: nézd meg a git log-ot és a diffet, keresd meg,
melyik commit hozta, és javasolj: visszavonás (git revert) vagy célzott javítás. Az aranyminták és a tesztek
alapján döntsünk.
```

## Fázis vége

```
A <szám>. fázis végére értünk. Futtasd a teljes ellenőrzést, a /code-review high-ot a fázis commitjaira,
frissítsd a Haladás táblát, és írd le, mit próbáljak ki a Foglalástervező DEV-ben, mielőtt továbbmegyünk.
```
