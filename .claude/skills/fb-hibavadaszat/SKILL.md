---
name: fb-hibavadaszat
description: Egy Foglalástervező-modul vagy funkció szisztematikus hibakeresése – logikai hibák, határesetek (DST, hét határa, üres adat), sorrendfüggés, elavult döntések, csendes hibák, a koncepciótól való eltérés. Minden megerősített hiba bizonyító tesztet (it.fails) és HJ-bejegyzést kap a docs/hibajegyzek.md-ben; kódot nem javít. Akkor használd, ha a felhasználó hibákat kerestet, átvizsgáltat, auditot kér egy területre, vagy azt kérdezi, mi lehet rossz egy részben.
argument-hint: "<modul vagy funkció, pl. src/core/engine/bookingLink.ts vagy „közös briefing”>"
---

# Hibavadászat

Terület: $ARGUMENTS

A cél **feltárás és bizonyítás**, nem javítás. A végén a felhasználó dönt a javítások sorrendjéről.

## 1. A terület feltérképezése

1. Fájlok, exportok, hívók (`grep -rn`), a meglévő tesztek a `tests/` alatt.
2. A kódban hivatkozott követelmény-azonosítók (ALP-03, SZB-06, 9.6 …) → olvasd el ezeket a `docs/koncepcio.md`-ben
   (és a `docs/*-terv.md`-kben). Nézd meg a `docs/hibajegyzek.md`-t is, hogy ne vegyél fel újra ismert hibát.
3. Írd le a terület **szerződését** (a válaszodban, röviden): bemenetek, kimenetek, mit ígér a koncepció, milyen
   invariánsoknak kell mindig teljesülniük.

Nagy területnél (pl. „az egész motor”) bonthatod modulokra, és a modulokat párhuzamos átnéző alügynökökre
oszthatod; mindegyik ugyanezt a listát kapja, és a bizonyítás akkor is a te dolgod.

## 2. Ellenőrzőlista

Minden pontnál kérdezd: „milyen bemenetre adna ez rossz eredményt?”

- **Idő:** Europe/Budapest időzóna, a nyári/téli óraátállítás hete (március és október utolsó vasárnapja),
  éjfélen átnyúló foglalás, a hét határa (hétfő 00:00, vasárnap 24:00), napkelte–napnyugta, zárt vagy nyitott
  intervallumvég (`<` vagy `<=`), a `src/core/time/zoned.ts` megkerülése.
- **Üres, egy, sok:** nincs igény, egy növendék, nincs gép, minden gép karbantartáson, nincs vagy hiányos
  időjárás, nagyon sok igény (futásidő).
- **Azonosság és párosítás:** ugyanaz a növendék két igényben, egy foglalás két igényhez párosítva, csapattag
  egyénileg is tervezve, halasztott és közben döntött igény, törölt igényre hivatkozó döntés.
- **Sorrendfüggés:** függ-e az eredmény a bemenet sorrendjétől? (Keverd meg az igényeket egy tesztben.)
- **Elavult döntés** (TRV-12): a döntés olyan helyre vagy igényre szól, ami frissítés után már nem érvényes.
- **Limitek és határértékek:** pontosan a limiten, gördülő ablak széle, kerekítés, `NaN` vagy `undefined` az
  összegben, nullával osztás (pl. nulla súlyösszeg).
- **Csendes hibák:** elnyelt kivétel (`catch {}`), mindent eltakaró alapérték (`?? 0`, `?? []`), korai `return`,
  ami egy esetet kihagy, figyelmeztetés helyett néma kimaradás.
- **Adatfrissítés (main):** részleges hiba, 429-es várakozás, elavult gyorsítótár, félbeszakadt frissítés után
  vegyes állapot.
- **Felület:** frissítés után elavult állapot, a `planWorker` versenyhelyzete (régebbi eredmény felülír újabbat),
  hiányzó effekt-függőség, duplán futó effekt.
- **Alapszabályok:** ALP-02 (hálózat csak az `allowedFetch`-en át), ALP-03 (nincs mutation), ALP-06 (kulcs),
  személyes adat naplóban vagy jelentésben.
- **Koncepció ↔ kód:** amit a koncepció ígér, de a kód nem csinál, és fordítva.

## 3. Bizonyítás

1. Minden gyanúhoz a legkisebb **szintetikus** teszt (`tests/fixtures/syntheticWeek.ts`, `syntheticFlightLogger.ts`
   segédfüggvényeivel). Valódi név, e-mail, komment nem kerülhet bele.
2. Ha a teszt megerősíti a hibát: maradjon a repóban `it.fails('HJ-xxx: <egy mondat>', …)` formában (a tesztsor
   zöld marad, amíg a hiba él; javításkor `it`-re vált).
3. Ha nem lehet tesztelni (pl. felületi időzítés), írd le a levezetést lépésről lépésre: fájl:sor, bemenet, mi
   történik.
4. Ami nem bizonyítható és nem is valószínű, ne kerüljön be.

## 4. Jegyzés

A `docs/hibajegyzek.md` végére, a ott leírt formátumban: következő szabad HJ-szám, súlyosság (S1–S4), terület,
„Mi a hiba” az oktató szemszögéből, „Mikor jön elő”, bizonyíték, érintett követelmény, javaslat (melyik rétegben
javítandó), állapot (`gyanú` vagy `megerősítve`).

## 5. Zárás

1. `npm run typecheck`, `npm run lint`, `npm test` zöld (az `it.fails` tesztek is).
2. Commit: `Feltárás: <terület> (HJ-xxx–HJ-yyy)`; a CLAUDE.md munkamenete szerint push a `dev`-re.
3. A felhasználónak: a talált hibák súlyosság szerint, egy-egy mondatban, és a kérdés, mit javítsunk és mikor.
   Kódot ne javíts, amíg nem kéri.
