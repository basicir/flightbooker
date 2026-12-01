# Hibajegyzék

A refaktor (`docs/refaktor-terv.md`) során feltárt hibák, elvarratlan szálak és UX-problémák nyilvántartása.
Az azonosító (HJ-001, HJ-002 …) állandó: kódban, tesztben és commitban erre hivatkozunk. Személyes adat (név,
e-mail, foglalási komment) nem kerülhet bele, a példák szintetikusak.

## Súlyosság

| Fokozat | Jelentés |
|---|---|
| **S1** | Rossz vagy elveszett foglalás, kizáró feltétel sérül, adatvesztés, az alapszabályok (ALP-02/03/06) sérülnek. |
| **S2** | Hibás vagy félrevezető javaslat, indoklás, figyelmeztetés; a munkafolyamat elakad. |
| **S3** | Kényelmetlen, zavaró, következetlen felület vagy szöveg; a munka elvégezhető. |
| **S4** | Kódminőség, hiányzó teszt, jelöletlen követelmény; a felhasználó nem látja. |

## Állapotok

`gyanú` (még nincs bizonyítva) → `megerősítve` (bizonyító teszt vagy egyértelmű levezetés) → `javítva (commit)`
vagy `elvetve (indok)` vagy `később`.

## Bejegyzések

Formátum (új bejegyzés a lista végére):

```
### HJ-001 · S2 · motor/bookingLink · megerősítve
**Mi a hiba:** egy mondat, az oktató szemszögéből (mit lát, mi történik).
**Mikor jön elő:** a feltételek (pl. két egyforma feladatú igény ugyanannál a növendéknél, DST-hét).
**Bizonyíték:** `tests/core/engine/bookingLink.test.ts` – `it.fails('HJ-001: …')`, vagy a levezetés.
**Érintett követelmény:** 9.6, FLI-18
**Javaslat:** a javítás iránya, és hol (melyik rétegben).
**Döntés / állapot:** …
```

### HJ-001 · S2 · motor/bookingLink · megerősítve
**Mi a hiba:** ha egy növendéknek ugyanazon a napon, ugyanazon a gépen két foglalása van, és a két hely átfed, a
program a FlightLogger által visszaadott sorrendtől függően rossz igényhez párosíthatja őket. A rögzített igény
ilyenkor „a FlightLoggerben máshol van” (áthelyezve) jelzést kap, pedig pontosan a rögzített helyén van, a másik
igény pedig a rossz foglalást kapja. Mivel a sorrend frissítésenként változhat, a jelzés meg is fordulhat.
**Mikor jön elő:** két átfedő (vagy egymást érintő) foglalás ugyanazzal a növendékkel és géppel; az egyik igény
rögzítettnek jelölt, a foglalás azonosítója nélkül (régebbi tervezet, vagy még nem párosított).
**Bizonyíték:** `tests/core/engine/determinism.test.ts` – `it.fails('HJ-001: …')`; a véletlen hetek közül a
`richWorld(5)` is ezt mutatja (a determinizmus-próba ezt a hetet ezért kihagyja, amíg a hiba él).
**Gyökérok:** `src/core/engine/bookingLink.ts`, `linkBookings` 1. a) lépés: `active.find(… atSlot(…))` az első
átfedő foglalást választja, nem a legjobban illeszkedőt. Ugyanez a minta a 2. lépésben (`atSent`) is.
**Érintett követelmény:** 9.6, FLI-08, FLI-18
**Javaslat:** az átfedő jelöltek közül az azonos kezdésű, utána a legnagyobb átfedésű, végül az azonosító szerint
első nyerjen (mint a `nearest` rendezésnél). Javítás után a `richWorld(5)` visszakerül a determinizmus-próbába.
**Döntés / állapot:** megerősítve, a 2. fázisra javasolt (a refaktor előtt).

### HJ-002 · S4 · motor (rendezés) · megerősítve (levezetés)
**Mi a hiba:** a motor a `localeCompare`-t nyelv megadása nélkül használja (a `src/core` alatt 47 helyen, például
az igények feldolgozási sorrendje, `plan.ts:149`). Ez a futtató környezet nyelvének rendezési szabályát követi.
Magyar nyelvű rendszeren az Electron-felület (és vele a motor) magyar szabállyal rendez, ahol a `cs`, `dz`, `gy`,
`ly`, `ny`, `sz`, `ty`, `zs` egy betű. A tesztek angol szabállyal futnak. Az igény-azonosítók (`newRequestId`)
véletlenszerű kisbetűket tartalmaznak, így egyenlő helyzetben a magyar gépen más igény kerülhet előre, mint a
teszteken, és két különböző nyelvű gép ugyanarra az adatra más tervet adhat.
**Mikor jön elő:** egyenlő pontszámú versengésnél, ha az azonosítókban ilyen betűpár áll az eltérés helyén.
**Bizonyíték:** `node -e` próba: angolul `csa < cz`, magyarul `cz < csa`; a motor a felületen fut (`planWorker`).
**Érintett követelmény:** 7.1 (determinisztikus motor)
**Javaslat:** a motorban az azonosítók rendezése nyelvfüggetlen legyen (egyszerű `<` összehasonlítás vagy
`localeCompare(x, 'en')`); a felületen a nevek rendezése marad magyar (`'hu'`). Ez viselkedés-változás, külön
„Viselkedés:” commit, az aranyminta-eltérések átnézésével.
**Döntés / állapot:** megerősítve; javítás a felhasználó döntése szerint (2. fázis vagy a refaktor után).

## Elvarratlan szálak – kiinduló lista (2026-12-01)

A `bash .claude/skills/fb-szalak/kovetes.sh --csak-hianyos` szerint ezekre az MVP-követelményekre a kód (`src/`,
`tools/`) nem hivatkozik, és egy részükre teszt sem. Lehet, hogy meg vannak valósítva, csak az azonosító hiányzik
mellőlük; ezt a `/fb-szalak` dönti el tételenként, és a valódi hiányok HJ-bejegyzést kapnak.

| Azonosító | Röviden | Teszt hivatkozik? | Besorolás |
|---|---|---|---|
| ADT-08 | Rögzítés előtt összeveti a tervet a FlightLogger friss állapotával | nem | ellenőrizendő |
| ALP-01 | Különálló, helyben futó alkalmazás | nem | ellenőrizendő (valószínűleg csak jelöletlen) |
| ALP-04 | A foglalásokat az oktató rögzíti | nem | ellenőrizendő (valószínűleg csak jelöletlen) |
| FLI-06 | „Foglalás megkezdése”: a szkript a FlightLogger saját ablakát tölti ki | nem | ellenőrizendő (a szkriptben) |
| FLI-07 | Amit a szkript nem tud egyértelműen kitölteni, azt mentés előtt jelzi | nem | ellenőrizendő (a szkriptben) |
| FLI-10 | A csomag és a lista csak a vágólapon és a böngésző helyi tárában | nem | ellenőrizendő |
| FLI-13 | Az igény űrlapján a tervezéshez szükséges mezők kiemelve | nem | ellenőrizendő |
| FLI-15 | A tervbe tett lemondás is importálható | igen | ellenőrizendő |
| FLI-16 | A naptár oktatói sorában egy foglalásra kattintva … | nem | ellenőrizendő |
| KIT-02 | A lista növendék, azon belül feladat szerint választható | igen | ellenőrizendő |
| LIM-04 | Pihenőidő ellenőrzése oktatónál és növendéknél | nem | ellenőrizendő |
| NOV-07 | Növendékenként megadható a briefing preferált időtartama | igen | ellenőrizendő |
| SZB-07 | Szimulátor is foglalható, az időjárás nem korlátozza | igen | ellenőrizendő |
| SZB-18 | Lehetőleg olyan gépekre tesz, amelyek aznap már repülnek | igen | ellenőrizendő |
| TRV-05 | Minden dilemmához ajánlás és pro-kontra érvek | nem | ellenőrizendő (valószínűleg csak jelöletlen) |
| TRV-11 | Mozgatáskor azonnal újraellenőrzi a feltételeket | nem | ellenőrizendő |

Szándékosan későbbre tett vagy elvetett, ezért nem hiány: ADT-09, ERF-06, LIM-07, NOV-09, NOV-10, NOV-11, TRV-13.
További 31 követelményre van kód, de nincs teszt; a listát a szkript adja.
