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

### HJ-001 · S2 · motor/bookingLink · javítva
**Mi a hiba:** ha egy növendéknek ugyanazon a napon, ugyanazon a gépen két foglalása van, és a két hely átfed, a
program a FlightLogger által visszaadott sorrendtől függően rossz igényhez párosíthatja őket. A rögzített igény
ilyenkor „a FlightLoggerben máshol van” (áthelyezve) jelzést kap, pedig pontosan a rögzített helyén van, a másik
igény pedig a rossz foglalást kapja. Mivel a sorrend frissítésenként változhat, a jelzés meg is fordulhat.
**Mikor jön elő:** két átfedő (vagy egymást érintő) foglalás ugyanazzal a növendékkel és géppel; az egyik igény
rögzítettnek jelölt, a foglalás azonosítója nélkül (régebbi tervezet, vagy még nem párosított).
**Bizonyíték:** `tests/core/engine/determinism.test.ts` – `it('HJ-001: …')` (javításig `it.fails`); a véletlen hetek
közül a `richWorld(5)` is ezt mutatta (a javítással visszakerült a determinizmus-próbába).
**Gyökérok:** `src/core/engine/bookingLink.ts`, `linkBookings` 1. a) lépés: `active.find(… atSlot(…))` az első
átfedő foglalást választja, nem a legjobban illeszkedőt. Ugyanez a minta a 2. lépésben (`atSent`) is.
**Érintett követelmény:** 9.6, FLI-08, FLI-18
**Javaslat:** az átfedő jelöltek közül az azonos kezdésű, utána a legnagyobb átfedésű, végül az azonosító szerint
első nyerjen (mint a `nearest` rendezésnél). Javítás után a `richWorld(5)` visszakerül a determinizmus-próbába.
**Döntés / állapot:** javítva (8f158b8, 2026-12-04), a HJ-015-tel együtt. A helyen lévő jelöltek közül a
`bestAt` választ: egyező feladatú, azonos kezdésű, legnagyobb átfedésű, végül az azonosító szerint első. Ugyanez a
kiküldött hely (importált áthelyezés, `created`; közvetlenül felvitt igény, `atSent`) keresésénél.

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

## 1. fázis leletei (2026-12-02)

Nyolc terület átnézése (motor, kiértékelés, párosítás és tervezet, figyelés és szabad helyek, szabályok és
időjárás, adatfrissítés és import, felületi állapot, karbantartási fotó és frissítés), valamint a követelmény-
nyomkövetés eredménye. A bizonyító tesztek a `tests/feltaras/` alatt vannak, `it.fails('HJ-xxx: …')` formában
(a tesztsor zöld, amíg a hiba él; javításkor `it`-re vált). „Levezetés” jelölésnél a bizonyíték a kódsorok
lépésenkénti végigkövetése (a felület időzítése node-ban nem tesztelhető).

A „Javasolt fázis” oszlop javaslat: **2** = a refaktor előtt (súlyos, vagy a refaktoron kívüli kódban van),
**3+** = a motor átalakítása közben vagy után (az átalakított kódban egyszerűbb), **5/6** = a felület, illetve a
főfolyamat fázisában. A döntés a felhasználóé.

| HJ | S | Terület | Röviden | Bizonyíték | Javasolt fázis |
|---|---|---|---|---|---|
| 003 | S1 | adatfrissítés | Hibás foglaláslekérdezés után üres foglaláslista: minden rögzített „hiányzik”, ütköző import, és ez a gyorsítótárba is kerül | teszt || 2 – **javítva** |
| 004 | S1 | motor/gépóra-keret | Hosszú operációs kiesés repült időnek számít: utána a keret „újraindul”, a gépre korlátlanul tervez | teszt || 2 – **javítva** |
| 005 | S1 | motor/gépóra-keret | A figyelmeztetéssel vállalt repülés nem számít a keretbe: túltervezés, repülés a várható karbantartásra | teszt || 2 – **javítva** |
| 006 | S1 | karbantartási fotó | Flottán kívüli gép óráit egy betűben eltérő flottabeli géphez rendeli, és magától elmenti (kimaradt betű) | teszt (OCR) || 2 – **javítva** |
| 007 | S1 | karbantartási fotó | Ugyanez „hasonló jel” cserével (Q–O, O–D, I–J, I–L) | teszt (OCR) || 2 – **javítva** |
| 008 | S2 | motor/döntések | Az ajánlott „vállalom” válasz visszajátszva megdől, a dilemma visszajön: a munkafolyamat elakad | teszt | 2 – **javítva** |
| 009 | S2 | motor/autoResolve | „Döntse el a rendszer” ugyanazt a megdőlő döntést ismétli 25-ször | teszt | 2 – **javítva** |
| 010 | S2 | motor/standby | Standby után halasztott elmélet standbyként a tervben és a rögzítési listán marad | teszt | 3+ |
| 011 | S2 | motor/fix ütközés | Be nem férő fix igény kiszorítja a másikat; az ajánlásokat követve mindkettő elvész | teszt | 3+ |
| 012 | S2 | motor/limitek | A vállalt foglalás nem számít a limitekbe: a dilemma elhallgatja a valós túllépést | teszt | 2 – **javítva** |
| 013 | S2 | motor/standby | FlightLoggerbe került párosított repülés után a standby hamis üzenettel kiesik | teszt | 3+ |
| 014 | S2 | motor/térkép | A térkép az áthelyezendő foglalás régi helyét kettős foglalásnak mutatja | teszt | 3+ |
| 015 | S2 | párosítás | Rögzített igény hely szerint elviheti egy másik igény azonosítóval követett foglalását | teszt | 2 – **javítva** (a 001-gyel együtt) |
| 016 | S2 | tervezet | A következő héten törölt átvett halasztás az újranyitáskor csendben visszakerül | teszt | 2 – **javítva** |
| 017 | S2 | fizetett idő | Másik oktatóra átírt foglalás továbbra is az oktató fizetett idejébe számít | teszt | 2 – **javítva** |
| 018 | S2 | párosítás | Kiküldött és elmentett, majd halasztott igény foglalása nem jelenik meg „még foglalt”-ként | teszt | 2 – **javítva** |
| 019 | S2 | párosítás | Kiküldött, el nem mentett elmélet idegen termes foglaláshoz párosul, és ez végleges | teszt | 2 – **javítva** |
| 020 | S2 | figyelés | Csapattagok egyenkénti javaslatánál a „Marad így” rosszul működik | teszt | 3+ |
| 021 | S2 | figyelés/helyek | Napközben elmarad a visszahozási javaslat, a növendék eltűnik a „Van még hely?” listáról | teszt | 3+ |
| 022 | S2 | figyelés | Eltérő briefingű FlightLogger-foglalást eltolt repülési idővel figyel (rossz idő jelzése elmarad) | teszt | 3+ |
| 023 | S2 | helyek | Halasztott elmélet minden résztvevőjét kizárja a „van még hely” jelzésből | teszt | 3+ |
| 024 | S2 | időjárás | Modellkeverésnél a zivatarkódok átlaga nem zivatarkód: elmarad a zivatarveszély | teszt | 2 – **javítva** |
| 025 | S2 | limitek | A növendék más oktatóval repült ideje kimarad a növendéki limitekből | teszt | 2 – **javítva** |
| 026 | S2 | adatfrissítés | Új növendék korábbi foglalásai 7 napig hiányoznak a limitekhez | teszt | 2 – **javítva** |
| 027 | S2 | adatfrissítés | Lapozás közbeni változásnál ugyanaz a foglalás kétszer kerül a pillanatképbe | teszt | 2 – **javítva** |
| 028 | S2 | import | Eltérő FlightLogger-időzónánál a felvitt foglalások eltolódnak, jelzés nélkül | teszt (a jelzés hiánya) | 2 – **javítva** (jelzés; élő ellenőrzés hátra) |
| 029 | S2 | felület/mentés | Bezáráskor az utolsó módosítás (és a fókuszban lévő megjegyzés) elveszhet | levezetés | 2 – **javítva** |
| 030 | S2 | felület/döntések | Dupla kattintásra a visszavonás a következő döntést is törli | levezetés | 2 – **javítva** |
| 031 | S2 | felület/autoResolve | Kétszeri gombnyomásra dupla automatikus döntés; hétváltás közben rossz hétre kerül | levezetés | 2 – **javítva** |
| 032 | S2 | felület/hétváltás | Gyors kétszeri hétváltásnál a fejléc és a tervezet más hétről szól | levezetés (gyanú) | 2 – **javítva** |
| 033 | S2 | felület/import | Import utáni visszatéréskor a frissítés elnyelődik, a tételek „felviendők” maradnak | levezetés | 2 – **javítva** |
| 034 | S3 | motor/fix ütközés | Az ajánlás b-t tartaná meg, a tervezetben mégis a áll | teszt | 3+ – **javítva** |
| 035 | S3 | motor/stabilitás | Újratervezéskor a stabilitás a motorpróbával eltolt kezdést hasonlítja | teszt | 3+ – **javítva** |
| 036 | S3 | motor/gépóra-tartalék | Rögzített karbantartás után a tartalék-pont a régi keretből számol | teszt | 3+ – **javítva** |
| 037 | S3 | helyek | Repülésre bizonytalan idejű helyet is kínál, a felület „repülhető időt” ír | teszt | 3+ – **javítva** |
| 038 | S3 | figyelés/helyek | A „következő 2 nap” kétféle (naptári nap vs. 48 óra) | levezetés | 3+ – **javítva** |
| 039 | S3 | figyelés | Kieső gépnél a csapatot más időre teszi, nem másik gépre | gyanú | 3+ – **javítva** |
| 040 | S3 | limitek | Oktatói feladatszám-szabálynál a lerepült feladatok kétszer számítanak | teszt | 3+ – **javítva** |
| 041 | S3 | limitek/szöveg | Kis túllépésnél „100 óra / 100 óra” üzenet | teszt | 3+ – **javítva** |
| 042 | S3 | adatfrissítés | 429 után a futó kérések egyszerre próbálkoznak újra | teszt | 6 – **javítva** |
| 043 | S3 | import-szkript | Mentés nélkül bezárt ablak után a tétel „mentve”, újraimportnál kimarad | levezetés (gyanú) | 6 |
| 044 | S3 | felület/figyelés | Csak importba kiküldött igényű hét nem „figyelendő” | teszt | 5 – **javítva** |
| 045 | S3 | felület/idővonal | Óraátállítás vasárnapján a foglalások egy órával elcsúszva látszanak | levezetés | 5 – **javítva** |
| 046 | S3 | karbantartási fotó | Szerkesztés a visszaszámlálás alatt a biztos sorok mentését is leállítja | levezetés | 5 – **javítva** |
| 047 | S3 | elvarratlan szál | NOV-07 (növendékenkénti briefing-idő) nincs megvalósítva | kódolvasás | döntés – **elvetve** |
| 048 | S3 | felület | A Figyelmeztetések képernyő az útvonal hiányzó előrejelzését nem listázza | kódolvasás | 5 – **javítva** |
| 049 | S3 | súgó | A heti rutin a kézi mód gombját írja elő, az alap (automatikus) módban nincs ilyen | kódolvasás | 5 – **javítva** |
| 050 | S3 | rögzítés | Rögzítés előtt nincs összevetés friss adattal (ADT-08 részben) | gyanú | 5 – **javítva** |
| 051 | S4 | motor | Repülőtér nélkül az éjszakai feladat délelőttre is kerülhet | teszt | 3+ |
| 052 | S4 | hálózat | Az engedélyezési lista az Open-Meteo felé bármely paramétert átenged | teszt | 6 |
| 053 | S4 | motor/modell | Két figyelmeztetés-fajtát semmi nem állít elő (halott érték) | kódolvasás | 3 |
| 054 | S4 | nyomkövetés | 14 követelmény jelöletlen, 31-nek nincs megjelölt tesztje | szkript | 3+ |
| 055 | S2 | motor/döntések és gépóra-keret | A csak a motor korábbi repülései után a keretbe férő hely visszajátszva megdől (2026-12-04) | teszt | 2 – **javítva** |
| 056 | S3 | felület/Heti igények | A „Feladat: Helyi / Útvonal” címke ütközik a „feladat” (képzési feladat) fogalommal | bejárás | 5 |
| 057 | S3 | felület/Heti igények | Az üres hét szövege „Kattints bal oldalt”, keskeny ablakban a lista fölül van | bejárás | 5 |

### HJ-003 · S1 · adatfrissítés (main/data/refresh) · javítva
**Mi a hiba:** ha a frissítésben a foglalások lekérdezése hibát ad (429 a próbálkozások után, 5xx, GraphQL-hiba), a
pillanatképben a hét foglalásai helyett üres lista van. Az oktató egy hibasort lát, de a motor úgy dolgozik, mintha a
FlightLoggerben nem volna foglalás. Minden rögzített, párosított igény „nincs meg a FlightLoggerben” lesz, a hét közbeni
figyelés újratervezést vagy halasztást kínál, a gépek és az oktató szabadnak látszanak, így az import ütköző vagy dupla
foglalást kínálhat. A hiányos csomag a heti gyorsítótárba is kerül, és a következő indításkor ez jelenik meg először.
**Mikor jön elő:** a „Foglalások” rész hibája, miközben a gépek lekérdezése sikerül (a HJ-042 ezt valószínűbbé teszi).
**Bizonyíték:** `tests/feltaras/adat-import.test.ts` – `it('HJ-003: …')` (a hét és a hét eltelt része), és
`tests/main/data/refresh.test.ts` (a gépek és a foglalások hibája végzetes, a többi rész hibája nem).
**Gyökérok:** `src/main/data/refresh.ts:377–383` (hibánál üres `bookings`, csak hibaszöveg), `src/main/ipc.ts:209–213` (a
részleges csomag is a gyorsítótárba megy).
**Érintett követelmény:** ADT-01, ADT-02, ADT-08, FLI-08, FLI-18
**Javaslat:** a foglalások hibája ne legyen részleges siker: vagy az egész frissítés sikertelen (a régi adat marad), vagy
a pillanatkép „hiányos foglalások” jelzést kap, amelyre a párosítás és az import nem dönt. Hiányos csomag ne kerüljön a
gyorsítótárba.
**Döntés / állapot:** javítva (9a501fe, 2026-12-02): a hét foglalásainak vagy a korábbi foglalásoknak
(ebben van a hét már eltelt része) a hibája az egész frissítést meghiúsítja, mint a gépeké. A felületen a korábbi
adat marad a hibaüzenettel, hiányos csomag nem kerül a gyorsítótárba. A HJ-042 (429-es újrapróbálás) ettől
függetlenül nyitott, csak ritkábbá teszi a hibát.

### HJ-004 · S1 · motor/gépóra-keret (context) · javítva
**Mi a hiba:** a gép kiesését jelző hosszú operációs foglalást a program repült időnek veszi a gépóra-keretben. Az oktató
hamis figyelmeztetést kap („a kirepülhető keret a <kiesés kezdete>-kor kezdődő repülésnél elfogy … nem tervezek rá”), a
program a kiesés kezdetére vetít karbantartást, utána pedig újraindultnak veszi a számlálót. A kiesés utáni repüléseket
így semmi nem korlátozza: egy gépre, amelyben 1 tervezhető óra maradt, csütörtökön akárhány repülést tesz kizáró jelzés
nélkül.
**Mikor jön elő:** több napos operációs foglalás (kiesés) a kirepülhető idő megadásának napján vagy utána, amely hosszabb
a maradék tervezhető óráknál (alap 40 órás keretnél kétnapos kiesés már elég).
**Bizonyíték:** `tests/feltaras/motor-kiertekeles.test.ts` – két `it('HJ-004: …')`; a kontroll kiesés nélkül kizáró
`reserve` jelzést kap.
**Gyökérok:** `src/core/engine/context.ts:455–456` (`#buildIndexes`: minden nem karbantartási gépfoglalás repülésként
kerül a keretbe; a FlightLogger minden gépfoglaláshoz ad repülési időt), `maintenance.ts:86–96`, `context.ts:379`.
**Érintett követelmény:** SZB-06, 7.2, 7.6
**Javaslat:** a `LONG_BOOKING_MS` feletti operációs foglalás ne kerüljön a keretbe (ugyanaz a szabály, mint az
`#indexExisting` kiesés-szabálya); a rövid operációs repülés maradjon.
**Döntés / állapot:** javítva (aaef256, 2026-12-02): a 12 óránál hosszabb operációs foglalás (a gép kiesése,
ugyanaz a határ, mint a kizáró kiesésé) nem kerül a gépóra-keretbe; a rövid operációs repülés beszámít. Az aranyminta
nem változott (a gazdag hetekben nincs ilyen foglalás). Nyitott kérdés: a több napos bérlés repülési ideje továbbra is a
teljes foglalás (valódi repülés, de ismeretlen hosszú) – ha előfordul, külön döntés.

### HJ-005 · S1 · motor/gépóra-keret (context, plan) · javítva
**Mi a hiba:** a figyelmeztetés vállalásával elhelyezett repülés a mohó kör alatt nem számít a gép keretébe, ezért a motor
a teljes keretet kiosztja a többi igénynek; a kör végén a vállalt repülés is a gépre kerül, és a keret túlcsordul. A
próbán 3 óra repülés került a 2 tervezhető órára, dilemma nélkül; a motor saját repülése „Kézi felülbírálás” jelzést
kapott, egy pedig pontosan a várható karbantartás kezdetére esett (SZB-20 tiltja).
**Mikor jön elő:** `assign` döntés `acceptWarnings: true`-val, és a mohó kör ugyanarra a gépre más repülést is tesz.
**Bizonyíték:** `tests/feltaras/motor-kiertekeles.test.ts` – `it('HJ-005: …')`; két kontroll (döntés nélkül, illetve
vállalás nélkül) zöld.
**Gyökérok:** `context.ts:211–213` (a `#reserved` csak ütközésként számít), `context.ts:304–313` (a `#usage` csak a
`#placements`-et járja be), `plan.ts:386–390` és `:938–942`. Közös gyökér a HJ-012-vel.
**Érintett követelmény:** SZB-06, SZB-20, LIM-02
**Javaslat:** a lefoglalt (vállalt) repülések számítsanak a keretbe és a limitekbe (HJ-012); a tiszta hely elvételét elég
az ütközésvizsgálattal kizárni.
**Döntés / állapot:** javítva (a5fee66, 2026-12-02): a vállalt figyelmeztetéses döntés lefoglalása
(`reserve(…, { counted: true })`) a mohó kör alatt is beszámít a gép keretébe; a fix időpontok ideiglenes lefoglalása
továbbra is csak ütközés. A limitek része (HJ-012) szándékosan nem változott, az külön javítás. Aranyminta: 31 hívás
kimenete változott (a gazdag hetek és a bizonyító teszt), mind ugyanabból az okból: a motor saját repülésén a keret
miatti „Kézi felülbírálás” 1 → 0, a vállalt döntéseken 76 → 56, a túlcsordulás-jelzés (`maintenanceDue`) 179 → 168;
ahol a vállalt repülés eleve túllépi a keretet, a motor már a kör alatt a várható karbantartással számol, így utána
(a keret újraindulása után) tervezhet a gépre (2 hívásban emiatt több repülés kapott helyet).

### HJ-006 · S1 · karbantartási fotó (lajstrom-illesztés) · javítva
**Mi a hiba:** ha a képen egy flottán kívüli gép szerepel (a tesztben HA-DQE, 13 óra), és a flottában van egy betűben
eltérő gép, amely nincs a képen (HA-DPE), a program a HA-DQE óráit HA-DPE-ként olvassa be, „egyezik” jellel, és 5 mp után
magától elmenti. A HA-DPE gépóra-kerete így egy másik gép adatából áll össze.
**Mikor jön elő:** a második (a flotta jeleire szűkített) olvasás kihagyja a flottán kívüli betűt, és a maradék egy
flottabeli géphez illik, amely nincs a képen.
**Bizonyíték:** `tests/feltaras/karbantartas-frissites.test.ts` – `it('HJ-006: …')`, valódi helyi OCR-rel a szintetikus
képen.
**Gyökérok:** `src/core/maintenanceSheet/read.ts:367` (szűkített jelkészlet), `registration.ts:86–87` (egy kimaradt jel
elfogadva), `read.ts:394–399` (a második olvasás találata egyedül is elfogadott).
**Érintett követelmény:** ERF-04, SZB-06
**Javaslat:** a szűkített olvasat csak megerősíthesse az elsőt; ha az első nem talált gépet vagy a kettő eltér, a sor
„ellenőrizendő”. Magától csak két olvasattal megerősített, pontos lajstrom-találat mentődjön.
**Döntés / állapot:** javítva (c7bf3fa, 2026-12-02): a sor csak akkor „egyezik” (és csak akkor
mentődik magától), ha az általános (nem szűkített) első olvasat ugyanazt a flottabeli gépet találta, és pontosan
egyezik vele, vagy csak betű–szám tévesztésben tér el (`registrationCertain`); a szűkített olvasat egyedül nem
azonosíthat gépet. A többi sor „ellenőrizendő”, a megjegyzés megnevezi a gépet. Ára a valódi (helyi) fotókon:
kb. 180 helyes sorból 9 (fotónként 0–2) ellenőrizendő lett, 8 közülük a táblázat betűtípusa miatt (J-t I-nek olvas),
az órák mindenhol helyesek. A koncepció ERF-04 pontja és a súgó pontosítva.

### HJ-007 · S1 · karbantartási fotó (lajstrom-illesztés) · javítva
**Mi a hiba:** a hibátlanul olvasott, flottán kívüli HA-DQE-t a program a flottabeli HA-DOE-hoz rendeli, mert a Q–O
cserét OCR-tévesztésnek veszi; a sor „egyezik”, és magától mentődik.
**Mikor jön elő:** két lajstromjel csak egy betűpárban tér el, ahol mindkettő betű: O–D, O–Q, I–J, I–L (például HA-SKO és
HA-SKD), és a flottabeli gép nincs a képen.
**Bizonyíték:** `tests/feltaras/karbantartas-frissites.test.ts` – `it('HJ-007: …')`, valódi helyi OCR-rel.
**Gyökérok:** `registration.ts:31–36`, `:87` (betű–betű „hasonló jel” 0,4); `autoAccept.ts:45` csak a `status === 'ok'`-ot
nézi, a lajstrom-illesztés pontosságát nem.
**Érintett követelmény:** ERF-04, SZB-06
**Javaslat:** nem pontos (távolság > 0) lajstrom-találat ne lehessen „ok”, vagy legalább ne mentődjön magától.
**Döntés / állapot:** javítva a HJ-006-tal együtt (c7bf3fa, 2026-12-02): két betű
tévesztése (O–D, O–Q, I–J, I–L) nem „biztos” lajstrom, a sor ellenőrizendő, magától nem mentődik.

### HJ-008 · S2 · motor/döntések visszajátszása (plan) · javítva
**Mi a hiba:** az oktató a figyelmeztetéses dilemmában az ajánlott „Foglalás …, a figyelmeztetés vállalásával” választ
adja, erre „…egy korábbi döntés miatt ütközik a tervezett foglalással (oktató). A döntés megdőlt.” üzenetet kap, és
ugyanaz a dilemma ugyanazzal az ajánlással jön vissza. A választ nem lehet elfogadni. Ugyanez érinti a verseny- és a
csereválasztást, és a térképről választott helyet is.
**Mikor jön elő:** a választott helyen azért nincs motorpróba, mert a gépen aznap korábban egy motor által tett repülés
van, és a motorpróba 20 percébe egy korábbi döntés vagy meglévő foglalás esik.
**Bizonyíték:** `tests/feltaras/motor-plan.test.ts` – `it.fails('HJ-008: …')`.
**Gyökérok:** a döntés az 1. lépésben, a motor elhelyezései előtt kerül helyre (`plan.ts:376`, `withRunUp`), ezért saját
motorpróbát kap; a `provisionalRunUp` (`context.ts:1264`) csak a többi elhelyezés motorpróbáját engedi el, ezért a
`plan.ts:381` vagy `:394` megdönti.
**Érintett követelmény:** TRV-06, TRV-08, 9.3, H08, H12
**Javaslat:** a döntés saját motorpróbája is ideiglenes legyen az ellenőrzésben (a repülés kezdete és a mag-idő számít);
a végleges idő a motorpróba-igazítással dőljön el.
**Döntés / állapot:** javítva (440686a, 2026-12-04). Az 1. lépésben a döntés saját motorpróbája is
ideiglenes (`provisionalOwnRunUp`): az oktató, a növendék, a ráérés, a tiltott időszak és az időablak a mag-időtől (a
repülés előtti briefingtől) számít; a végleges időt a motorpróba-igazítás adja. Ha a motorpróba a végleges tervben is
megmarad (a gépre aznap mégsem kerül korábbi repülés), és emiatt a hely nem tiszta (vállalt döntésnél: tervbeli
ütközés), a terv újraszámolódik, és erre a döntésre a korábbi, szigorú ellenőrzés vonatkozik: megdől, nem kerül
ütközéssel a tervbe. A tiltott időszak utáni hely (`randomWorld(61)`) is ide tartozott. Aranyminta: a `worlds.test.ts`
5 kimenetében a véletlen (vállalt) döntés régen a saját motorpróbája miatt dőlt meg, most megáll (egy „nincs hely”
dilemma eltűnik, a nap többi tételének terhelési pontszáma változik, a contrarian-kör eggyel kevesebb tervet hív); a
`motor-plan.test.ts`-ben az f3 a helyére kerül, és a `randomWorld(29)` „döntse el” 24 ismételt döntése eltűnt.

### HJ-009 · S2 · motor/autoResolve · javítva
**Mi a hiba:** a „többit döntse el a rendszer” gomb ugyanazt a megdőlő döntést ismétli a 25 körös korlátig: 25 egyforma
automatikus döntés, mind megdől, és utána is marad automatikusan eldönthető dilemma.
**Mikor jön elő:** amikor a verseny ajánlott helye a HJ-008 szerint visszajátszva megdől (a `randomWorld(29)` ilyen).
**Bizonyíték:** `tests/feltaras/motor-plan.test.ts` – két `it.fails('HJ-009: …')`.
**Gyökérok:** HJ-008, és az `autoResolve.ts:28–41` nem veszi észre, ha egy kör nem halad (megdőlt vagy már szereplő döntés).
**Érintett követelmény:** 9.3, H13, TRV-08
**Javaslat:** HJ-008 javítása; az `autoResolve` ne fűzzön újra már szereplő vagy az előző körben megdőlt döntést, és ilyenkor
álljon le.
**Döntés / állapot:** javítva (2179c56, 2026-12-04). A `randomWorld(29)` ismétlését a HJ-008 javítása
megszüntette; más okból megdőlő ajánlásnál (HJ-055, `randomWorld(74)`) az `autoResolveDecisions` a már szereplő döntést
(a bemenetieket is, az automatikus jelölés nélkül összevetve) nem fűzi újra, és ha egy kör nem hoz új döntést, leáll.
A megdőlt döntés egyszer, üzenettel marad (a Dilemmák képernyő „Megdőlt döntések törlése” gombja törli). Aranyminta:
meglévő kimenet nem változott (a meglévő tesztekben nem volt ismétlés), csak az új teszt hívásai kerültek be.

### HJ-010 · S2 · motor/standby és halasztás (plan) · javítva
**Mi a hiba:** ha az oktató standby elméletet tesz egy repülés mellé, majd az elméletet halasztja, az elmélet a halasztottak
között van, de standbyként a héten is a tervezetben és a rögzítési listában marad. Mellékesen: a motor helyet nem kapott
elmélethez is ajánl standbyt, „az elmélet saját helye is megmarad” szöveggel.
**Mikor jön elő:** a `defer` a `standby` döntés után áll a listában; a felületen a foglalatlan elmélet „Halasztás” gombja
(`DraftView.tsx:908`, Dilemmák „nincs hely”) pont így fűzi.
**Bizonyíték:** `tests/feltaras/motor-plan.test.ts` – két `it.fails('HJ-010: …')`; a fordított sorrend zöld.
**Gyökérok:** `plan.ts:327–339` (a `defer` ág a korábbi standby-döntést nem veszi ki), `:356`; ajánlás: `plan.ts:1004–1014`.
**Érintett követelmény:** SZB-15, TRV-12, TRV-17, H17
**Javaslat:** a `defer` vegye ki az igény korábbi standby-döntését (H17 mintájára); standby-ajánlás csak elhelyezett
elmélethez, vagy a szöveg igazodjon.
**Döntés / állapot:** javítva (2181256, 2026-12-05) a HJ-072 új standby-modelljével: a standby döntés csak még el nem
helyezett, nem halasztott elméletre hat, és a 4. lépés a halasztott elméletet kihagyja; a helyet nem kapott elmélethez
a standby a „nincs hely” dilemma szándékos lehetősége (az elméletnek nincs mellette saját helye). A két `it.fails`
rendes teszt lett (`tests/feltaras/motor-plan.test.ts`, „standby és halasztás”).

### HJ-011 · S2 · motor/fix időpontok ütközése (plan) · megerősítve
**Mi a hiba:** két fix időpont ütközik, de az egyiket (a) sehogy sem lehet elhelyezni (például karbantartáson a gépe). A
motor ekkor is kizárja a másikat (b), pedig b tisztán befér; a dilemma „a marad, b halasztódik”-ot ajánl, a „nincs hely”
dilemma pedig a-nak is halasztást. Ha az oktató az ajánlásokat követi, mindkét foglalás elvész a hétről.
**Mikor jön elő:** fix–fix ütközés, amelyben az azonosító szerint első igény más ok miatt nem helyezhető el.
**Bizonyíték:** `tests/feltaras/motor-plan.test.ts` – két `it.fails('HJ-011: …')`.
**Gyökérok:** `plan.ts:475` (a `blockedFromLoop.add(b.id)` feltétel nélkül), `:485`, `:494` (az ajánlás csak a súlyozott
összeget nézi, a kizáró sértést nem).
**Érintett követelmény:** 9.1, 9.2, TRV-05
**Javaslat:** csak akkor legyen fix ütközés, ha mindkét fix hely elhelyezhető; különben a be nem férő kapja a „nincs hely”
dilemmát, a másik rendesen elhelyeződik. Lásd még HJ-034.
**Döntés / állapot:** megerősítve.

### HJ-012 · S2 · motor/limitek és vállalt figyelmeztetés (plan, context) · javítva
**Mi a hiba:** a vállalt figyelmeztetéses foglalás a motor tervezése közben nem számít a limitekbe, ezért egy másik igény
figyelmeztetéses dilemmája elhallgatja azt a limit-túllépést, amely a vállalással valóban előállna (a példában a növendék
aznapi 3. feladata 2-es limit mellett), és enyheként ajánlja.
**Mikor jön elő:** vállalt (vagy kényszerített) foglalás mellett ugyanarra a napra vagy limitablakra további foglalás vagy
dilemma.
**Bizonyíték:** `tests/feltaras/motor-plan.test.ts` – három `it('HJ-012: …')` (a dilemma kimondja vagy elkerüli a
túllépést; a vállalt limit a vállaláskori tervvel értendő, és mentésen is átmegy; a régi döntés a régi módon).
**Gyökérok:** `plan.ts:386–390` (a vállalt foglalás csak lefoglalt időpont), `context.ts:693` (a `#rebuild` a lefoglaltakat
kihagyja a limitnaplókból). Közös gyökér a HJ-005-tel.
**Érintett követelmény:** LIM-02, 7.2, 8.4, TRV-05
**Javaslat:** a lefoglalt foglalás a limitekben és a keretben is számítson (HJ-005-tel együtt javítandó).
**Döntés / állapot:** javítva (d456e1d, 2026-12-04). A felhasználó döntése (2026-12-04): a vállalás csak
a vállaláskor kimondott limitekre szól. A „vállalom” döntés viszi ezek szabályait (`Decision.acceptedLimits`; a dilemma
figyelmeztetéses és csapat-opciója, a térképes választás; a kényszerítés limitet nem vállal). Ezekben a szabályokban
a vállalt repülés a tervezés közben nem számít (a vállaláskori tervvel együtt értendő, a LIM-02 forgatókönyv
változatlan), minden más limitben igen; a régebbi, mező nélküli döntés és a kézi mozgatás a korábbi módon egyik
limitben sem. Aranyminta: a mező miatt 437 kimenet kapott új mezőt, a mezőt figyelmen kívül hagyva csak a
`worlds.test.ts` 42 kimenete változott: a motor saját repülésein a limit-túllépés 8 → 0, összesen 281 → 214,
egy hívásban sem nőtt. A koncepció LIM-02 pontja pontosítva.

### HJ-013 · S2 · motor/standby és FlightLogger (plan) · javítva
**Mi a hiba:** miután az oktató felviszi a FlightLoggerbe a standbyhoz párosított repülést, a következő frissítés után a
standby kiesik a tervből ezzel a hamis üzenettel: „a standby mellé párosított repülés már nincs a terven. A döntés
megdőlt.” Új standby-ajánlás sem jön.
**Mikor jön elő:** standby-döntés után a párosított repülés FlightLogger-foglalását a frissítés lehozza.
**Bizonyíték:** `tests/feltaras/motor-plan.test.ts` – `it.fails('HJ-013: …')`.
**Gyökérok:** `plan.ts:969` (a `pairedFlightOf` csak az elhelyezettek közt keres), `:297–301`, `:955`.
**Érintett követelmény:** SZB-15, 9.4, 9.6, H06
**Javaslat:** a párosított repülés idejét a FlightLogger-foglalás helyéből is vegye; az üzenet ne állítsa, hogy a repülés
nincs a terven.
**Döntés / állapot:** javítva (2181256, 2026-12-05) a HJ-072-vel: a standby párja a FlightLoggerben rögzített repülés is
lehet (a foglalás helyéből), és a foglalása nem ütközés az elméletnek. Az `it.fails` rendes teszt lett.

### HJ-014 · S2 · motor/időpont-térkép (explore) · megerősítve
**Mi a hiba:** egy áthelyezendőnek jelölt FlightLogger-foglalás régi helyét a motor szabadnak veszi, a dilemmák
időpont-térképe viszont „Kettős foglalás: oktató, gép” figyelmeztetéssel mutatja (a saját igény régi helyén még a
növendéket is jelzi). A térkép mást mutat, mint a motor.
**Mikor jön elő:** van tervbe tett áthelyezés, és az oktató megnyitja a térképet.
**Bizonyíték:** `tests/feltaras/motor-plan.test.ts` – `it.fails('HJ-014: …')`.
**Gyökérok:** `explore.ts:96` (a nyers pillanatkép, a `withoutSuperseded` nélkül), hívó: `DilemmaWizard.tsx:441`.
**Érintett követelmény:** 9.2, 9.7, TRV-11, TRV-16
**Javaslat:** az `ExploreInput` kapja meg a `supersededBookings`-t, és a `createSlotExplorer` alkalmazza a `withoutSuperseded`-et.
**Döntés / állapot:** megerősítve.

### HJ-015 · S2 · párosítás (bookingLink) · javítva
**Mi a hiba:** egy azonosító nélkül rögzített igény a helyén talált foglalás alapján elviheti egy másik igény foglalását,
amelyet az a foglalás azonosítója szerint követ. Az oktató rossz párosítást lát (más feladatú foglalás tartozik az
igényhez), és a frissítés ezt véglegesen el is menti (FLI-18), így egy későbbi lemondás vagy áthelyezés a rossz foglalást
érinti. Az eredmény az igény-azonosítók ábécérendjétől függ.
**Mikor jön elő:** egy növendék két órája (L1, L2) helyet cserélt a FlightLoggerben; az egyik igény még azonosító nélkül
rögzített, a másik azonosítóval, és az ábécében hátrébb van.
**Bizonyíték:** `tests/feltaras/parositas-tervezet.test.ts` – `it('HJ-015: …')` (javításig `it.fails`); fordított
azonosító-sorrendben helyes volt.
**Gyökérok:** `src/core/engine/bookingLink.ts:353–364` – egy cikluson belül, igényenként keres azonosító és hely szerint; a
hely szerinti keresés a feladatot sem nézi. A HJ-001 rokona.
**Érintett követelmény:** 9.6, FLI-18
**Javaslat:** két menet: előbb minden rögzített igény az azonosítója szerint, utána a hely szerinti keresés; eltérő
feladatú repülési foglalás ne kapjon igényt. A HJ-001-gyel együtt javítandó.
**Döntés / állapot:** javítva (8f158b8, 2026-12-04). A `linkBookings` 1. lépése menetekben fut, minden menet minden rögzített
igényre: azonosító szerint, a rögzített helyen (más feladatú repülési foglalás nem), máshová téve (feladat vagy
résztvevők szerint), végül a helyén maradt, de más feladatúra írt foglalás (ha a feladata szerint máshol sincs; így
a FlightLoggerben átírt feladat nem lesz eltérés). A párok kimeneti sorrendje nem változott. Új tesztek: helyet
cserélt órák azonosító nélkül (mindkét ábécérendben), más feladatúra írt foglalás a helyén, és a feladat szerinti
igény elsőbbsége. Koncepció 9.6 pontosítva. Aranyminta (9 hívás): a HJ-001 tesztje; a `richWorld(5)` újra bekerült
determinizmus-hívása; `richWorld(32)` (7 determinizmus-, 1 világ- és 1 próbaszámolás-hívás): az f01 (L1, a rögzítésnél
régebbi adat) eddig a rögzített helyét átfedő L4-es fl5-öt vitte el, most az fl5 az L4-es f05-é (áthelyezve), az f05
már nem hiányzó és nem lemondott, az f01 lezárt helyen vár.

### HJ-016 · S2 · tervezet (syncDeferred) · javítva
**Mi a hiba:** ha az oktató a következő héten törli az átvett halasztott igényt, vagy leveszi a növendéket a hétről, a hét
következő megnyitásakor az igény csendben visszakerül, a motor újra betervezi, és felkerülhet a rögzítési listára is.
**Mikor jön elő:** átvett halasztás törlése a következő héten, majd a hét újranyitása (a szinkron a hét betöltésekor és a
háttérfigyelésben is fut).
**Bizonyíték:** `tests/feltaras/parositas-tervezet.test.ts` – `it('HJ-016: …')` (javításig `it.fails`).
**Gyökérok:** `src/core/draft/weekPlan.ts:382` – minden hiányzó másolatot újra hozzáad; a tervezet nem jegyzi meg a
szándékos törlést.
**Érintett követelmény:** TRV-17, TRV-20, H07
**Javaslat:** a törölt átvett másolat megjegyzése (azonosítólista), amelyet a `syncDeferred` nem hoz vissza; vagy a törlés
az előző hét halasztását is lezárja.
**Döntés / állapot:** javítva (e53209d, 2026-12-05). A tervezet a már átvett halasztott másolatokat a `carriedDeferred`
listában tartja (a `createWeekPlan` és a `syncDeferred` írja); a szinkron csak a listában nem szereplőt hozza, így a
törlés módjától függetlenül (Heti igények, növendék levétele, Elméletek) nem jön vissza. A korábbi héten visszavont
halasztás kikerül a listából, újra halasztva ismét átjön. Régebbi tervezetben a lista hiányzik: az első szinkron a
jelenlévő másolatokból állítja elő. Koncepció TRV-17 kiegészítve. Aranyminta: a `createWeekPlan` kimenetében az új mező
(5 hívás); a rá épülő tervezet-hívások bemenete ezért új.

### HJ-017 · S2 · fizetett idő (paidTime) · javítva
**Mi a hiba:** ha a rögzített igény foglalását a FlightLoggerben átírják egy másik oktatóra (az azonosító marad), a program
továbbra is az oktató fizetett idejébe számítja a repülést.
**Mikor jön elő:** azonosító szerint párosított foglalás, amelynek az oktatója már más.
**Bizonyíték:** `tests/feltaras/parositas-tervezet.test.ts` – `it('HJ-017: …')` (a teljes `plan()` → `paidTime()` lánc; javításig `it.fails`).
**Gyökérok:** `src/core/draft/paidTime.ts:152–157` – minden párosított foglalás beszámít, akkor is, ha más az oktatója.
**Érintett követelmény:** U2, 9.6
**Javaslat:** a párosított foglalás csak akkor számítson, ha az oktatója ő vagy üres; külön döntés, hogy a motor jelezze-e
a más oktatóhoz került követett foglalást.
**Döntés / állapot:** javítva (8871b4e, 2026-12-05). A párosított foglalás csak akkor számít a fizetett időbe, ha az
oktatója ő vagy üres; a más oktatóhoz átírt követett foglalás sehol nem számít (a terv tételei közé sem kerül, mert
a FlightLoggerben megvan). Nyitott kérdés (a felhasználó döntése): jelezze-e a program, hogy a követett foglalás más
oktatóhoz került. Aranyminta: nem változott.

### HJ-018 · S2 · párosítás (bookingLink, halasztás) · javítva
**Mi a hiba:** ha egy importba kiküldött és a FlightLoggerben elmentett igényt az oktató a frissítés előtt halaszt, a
program nem jelzi, hogy a foglalás még megvan (feladat nélküli repülésnél és minden elméletnél). Az igény átmegy a
következő hétre, a régi foglalás csendben megmarad: dupla foglalás.
**Mikor jön elő:** kiküldött hely (FLI-08), még nincs átvéve, ezért nincs foglalás-azonosító, és az igény halasztott.
**Bizonyíték:** `tests/feltaras/parositas-tervezet.test.ts` – `it('HJ-018: …')` (javításig `it.fails`) (üres `deferredStillBooked`).
**Gyökérok:** `bookingLink.ts:403–408` – a 3. lépés csak a feladat szerint keres (elméletnél semmit); a kiküldött helyet
csak a 2. lépés nézi, az pedig a halasztottat kihagyja (`:392`).
**Érintett követelmény:** 9.6, FLI-08, TRV-17
**Javaslat:** a 3. lépés a kiküldött helyen is keressen, a jövőbeli foglalásokra szűkítve.
**Döntés / állapot:** javítva (e53209d, 2026-12-05). A 3. lépés előbb a kiküldött helyen keres (a még el nem kezdődött,
a HJ-019 szerint illeszkedő foglalások közül, a HJ-001 rangsorával), utána a feladat szerint. Aranyminta: nem változott.

### HJ-019 · S2 · párosítás (bookingLink, kiküldött elmélet) · javítva
**Mi a hiba:** egy kiküldött, de a FlightLoggerben el nem mentett elmélet hozzápárosulhat az oktató ugyanott álló bármely
termes foglalásához, más osztállyal vagy növendékkel is. A frissítés ezt rögzítettként átveszi (FLI-18), és onnantól az
idegen foglalás azonosítóját követi; az oktató azt látja, hogy az elmélet „a FlightLoggerben” van, pedig nincs felvéve.
**Mikor jön elő:** a kiküldött hely nem évül el (csak az átvétel törli); később ugyanabban a teremben, átfedő időben egy
másik saját foglalás.
**Bizonyíték:** `tests/feltaras/parositas-tervezet.test.ts` – `it('HJ-019: …')` (javításig `it.fails`).
**Gyökérok:** `bookingLink.ts:240–241` (elméletnél elég a saját foglalás), `:394` (kiküldött hely).
**Érintett követelmény:** FLI-08, FLI-18, 9.6
**Javaslat:** a kiküldött helyen az elméletnél kötelező legyen a résztvevő- vagy osztályegyezés; kézi mozgatásnál vagy
újratervezésnél a kiküldött hely törlődjön.
**Döntés / állapot:** javítva (e53209d, 2026-12-05). A kiküldött helyen (importált új foglalás, közvetlenül felvitt igény,
halasztott igény) az elméletnél a növendékek egyike vagy az osztály is egyezik; növendék és osztály nélküli elméletnél
nincs mit összevetni. A rögzített helyre ez nem vonatkozik (ott az oktató jelezte, hogy a foglalás megvan). A kiküldött
hely törlése kézi mozgatáskor nem került bele: a résztvevő-egyezés mellett a maradék kockázat kicsi. Új teszt: a saját
növendékes és az osztályú foglaláshoz a kiküldött elmélet párosul. Aranyminta: nem változott.

### HJ-020 · S2 · figyelés (weekWatch, csapat) · megerősítve
**Mi a hiba:** ha egy FlightLoggerben lévő csapat egyben sehol nem fér be, a tagok egyenként kapnak javaslatot. A 2–4. tag
„Marad így” elutasítása nem marad meg (a javaslat visszajön), az 1. tagé viszont a csapattársak saját javaslatait is
eltünteti.
**Mikor jön elő:** közös briefing csapat, valamelyik tag helyén új akadály, és a csapat egyben nem fér be.
**Bizonyíték:** `tests/feltaras/figyeles-helyek.test.ts` – `it.fails('HJ-020: …')`.
**Gyökérok:** `src/core/engine/weekWatch.ts:404` (kivált tagnál kimarad az elutasítás vizsgálata), `:501` (csak az első tag
azonosítójával néz), `:575–583`.
**Érintett követelmény:** TRV-15, KBR-11, 9.7
**Javaslat:** a kivált tag a saját elutasítását nézze; a csapatszintű elutasítás csak a csapatjavaslatra vonatkozzon.
**Döntés / állapot:** megerősítve.

### HJ-021 · S2 · figyelés és szabad helyek (visszahozás) · megerősítve
**Mi a hiba:** napközben a halasztott igényre nem jön visszahozási javaslat, pedig a hét hátralévő része szabad és jó
idejű; a „Van még hely?” listáról a növendék teljesen hiányzik.
**Mikor jön elő:** ha a motor legjobb helye 2 órán belül kezdődne (például hétfő 12:00-kor 13:10-re tenné) – munkanap
közben ez a tipikus eset.
**Bizonyíték:** `tests/feltaras/figyeles-helyek.test.ts` – `it.fails('HJ-021: …')`.
**Gyökérok:** `weekWatch.ts:615`, `openings.ts:208` – a próbaszámolás nem ismeri a 2 órás előfeltételt, 2 órán belüli helynél
kihagyja az igényt, későbbit nem keres.
**Érintett követelmény:** TRV-17, KIT-03, KIT-07, KIT-08, 9.7
**Javaslat:** a visszahozási próba a 2 óra utáni legjobb helyre fusson (a figyelésben és a helykeresésben ugyanúgy).
**Döntés / állapot:** megerősítve.

### HJ-022 · S2 · figyelés (FlightLogger-foglalás ideje) · megerősítve
**Mi a hiba:** a figyelés a FlightLogger-foglalást eltolt repülési idővel értékeli, ha a foglalás briefingje eltér az
igényétől: a repülés idejére eső rossz időt nem jelzi, fordított eltérésnél téves riasztást adhat.
**Mikor jön elő:** a foglalás más briefinggel van a FlightLoggerben, mint az igényben (ott átírták, vagy az igény briefingje
a beállításokból vagy a feladatból igazodott).
**Bizonyíték:** `tests/feltaras/figyeles-helyek.test.ts` – `it.fails('HJ-022: …')`; azonos briefingnél sürgős áthelyezést
javasol.
**Gyökérok:** `weekWatch.ts:301` (`keep: 'start'`), `context.ts:614–621` (`#runUpTimes` az igény briefingjéből számol).
**Érintett követelmény:** TRV-15, TRV-22, 9.7
**Javaslat:** a figyelt FlightLogger-foglalás pontosan a saját idejével kerüljön a tervbe, motorpróba-újraszámolás nélkül.
**Döntés / állapot:** megerősítve.

### HJ-023 · S2 · szabad helyek (watchCapacity) és felület · megerősítve
**Mi a hiba:** egy halasztott elmélet minden résztvevőjét kizárja a „van még hely” jelzésből, pedig halasztott repülésük
nincs, és a helykeresés talál nekik helyet; egy csoportos elmélet így egy egész osztályt eltüntet.
**Mikor jön elő:** halasztott elmélet, amely 2 napon belül nem hozható vissza, vagy amelynek visszahozását elutasították.
**Bizonyíték:** `tests/feltaras/figyeles-helyek.test.ts` – `it.fails('HJ-023: …')`.
**Gyökérok:** `openings.ts:278–279` (minden halasztott igény növendéke), szemben a `findOpenings`-szal (`:122`); ugyanez a
„Van még hely?” ablakban: `src/renderer/src/state.tsx:540–541`.
**Érintett követelmény:** KIT-03, KIT-07
**Javaslat:** a kizárás csak a nem elméleti halasztott igények növendékeire vonatkozzon (a motorban és a felületen is).
**Döntés / állapot:** megerősítve.

### HJ-024 · S2 · időjárás (modellkeverés) · javítva
**Mi a hiba:** két modell is zivatart jelez az órára, a program mégsem jelöl zivatarveszélyt: nincs figyelmeztetés és
pontkorlát. A keverés a WMO-kódot súlyozott mediánnal számolja, és pontos felezésnél két kód átlagát adja (95 és 99 → 97,
96 és 99 → 98, 0 és 95 → 48 – egyik sem zivatarkód).
**Mikor jön elő:** a modellek különböző zivatarkódot adnak (95, 96, 99 – a jégesős kódot Közép-Európában csak a DWD
adja), és a súlyok pontosan felénél vált a sorrend (két modellnél gyakori); 1000 alatti CAPE mellett semmi sem pótolja.
**Bizonyíték:** `tests/feltaras/szabalyok-idojaras.test.ts` – `it('HJ-024: …')` (javításig `it.fails`).
**Gyökérok:** `src/core/weather/blend.ts:110` (a kódra is `weightedMedian`), `:50–62` (felezésnél átlag).
**Érintett követelmény:** H19, Q11, ADT-07, 7.4
**Javaslat:** a kódnál ne legyen átlagolás (súlyozott többség, alsó medián, vagy külön „zivatar-e” szavazás).
**Döntés / állapot:** javítva (8a764dc, 2026-12-05). Az időjárás-kód súlyozott mediánja felezésnél nem átlagol, az alsó
szomszéd marad (`weightedMedian(…, false)`): a koncepció szerint „egyetlen modell köde ne döntsön, a többség viszont
igen”. Két zivatarkód (95 és 99) zivatar marad; egyenlő súlyú 0 és 95 nem zivatar (egy modell nem dönt); három modellből
kettő zivatarkóddal zivatar. A látás és a felhőalap mediánja változatlanul átlagol. Új teszt a felezésre. Aranyminta:
nem változott.

### HJ-025 · S2 · limitek bemenete (context) · javítva
**Mi a hiba:** a növendék más oktatóval lerepült ideje kimarad a növendéki repültidő-limitekből (napi 4 óra, éves 900 óra),
így a terv figyelmeztetés és dilemma nélkül a limit fölé tehet egy repülést. Ugyanez a saját, már lerepült, de még el nem
könyvelt mai repüléssel.
**Mikor jön elő:** ha a pillanatképben van `studentFlights` (a trainings-lekérdezés sikerekor mindig), mert az csak a kulcs
gazdájának óráit tartalmazza, a program pedig minden múltbeli foglalás repült idejét nullázza.
**Bizonyíték:** `tests/feltaras/szabalyok-idojaras.test.ts` – `it('HJ-025: …')` (javításig `it.fails`) (3,5 + 1 óra a 4 órás limit mellett);
`studentFlights` nélkül a túllépés megjelenik.
**Gyökérok:** `src/core/engine/context.ts:267–272`.
**Érintett követelmény:** LIM-03, LIM-06, 8.3, 8.4
**Javaslat:** csak azokat a múltbeli foglalásokat nullázza, amelyekhez van időben átfedő repülés a `studentFlights`-ben.
**Döntés / állapot:** javítva (8a764dc, 2026-12-05). A növendék múltbeli foglalásának repült ideje csak akkor marad ki, ha
a repülések listájában (`studentFlights`) van vele időben átfedő repülés; a más oktatóval repült vagy még el nem
könyvelt repülés a foglalásból számít. Új teszt: az elkönyvelt saját repülés egyszer számít. Aranyminta: csak a
HJ-025 tesztje (f1 a 4,5 / 4 órás növendéki napi limit miatt jóváhagyandó dilemma lett).

### HJ-026 · S2 · adatfrissítés (korábbi foglalások gyorsítótára) · javítva
**Mi a hiba:** új növendék hozzárendelése után legfeljebb 7 napig hiányoznak a növendék 28 napos visszatekintésbe eső,
azóta nem módosított foglalásai, így a pihenő- és szolgálatiidő-limit kevesebbet számol, és a motor limitet sértő helyet
javasolhat.
**Mikor jön elő:** friss előzmény-gyorsítótár, és bővül a növendékek köre (vagy kulcscsere miatt más a nézőfelhasználó).
**Bizonyíték:** `tests/feltaras/adat-import.test.ts` – `it('HJ-026: …')` (javításig `it.fails`).
**Gyökérok:** `src/main/data/refresh.ts:235–248` (a gyorsítótár a mentéskori körre szűrt), `:244`, `:253`.
**Érintett követelmény:** H09, LIM-03, LIM-06
**Javaslat:** a gyorsítótár tárolja a szűrés azonosítóit; új azonosítónál teljes letöltés (mint a `trainings`-nél).
**Döntés / állapot:** javítva (814df3d, 2026-12-05). A korábbi foglalások gyorsítótára a szűrés felhasználóit is tárolja
(`pastBookings.userIds`: az oktató és a hozzárendelt növendékek); ha a mostani körben új azonosító van (új növendék,
más kulcs), vagy a régebbi gyorsítótárból hiányzik a lista, teljes letöltés jön.

### HJ-027 · S2 · adatfrissítés (lapozás) · javítva
**Mi a hiba:** ha lapozás közben a FlightLoggerben új foglalás kerül a lista elejére, ugyanaz a foglalás két lapon is
megjöhet, és kétszer kerül a pillanatképbe: kétszeres szolgálati idő, hamis limittúllépés, dupla fizetett idő.
**Mikor jön elő:** 100-nál több foglalás a heti ablakban, és változás lapozás közben.
**Bizonyíték:** `tests/feltaras/adat-import.test.ts` – `it('HJ-027: …')` (javításig `it.fails`).
**Gyökérok:** `src/main/net/flightLogger/client.ts:346–355` (`fetchAll` nem egyedít), `refresh.ts:380–381`, `:248`.
**Érintett követelmény:** ADT-01, ADT-02, LIM-01..03
**Javaslat:** azonosító szerinti egyedítés; a lapozás közbeni törlés ellen kisebb időablakok vagy elemszám-ellenőrzés.
**Döntés / állapot:** javítva (814df3d, 2026-12-05). A `FlightLoggerClient.fetchAll` a lapozott elemeket azonosító szerint
egyedíti (minden lekérdezésnél, nem csak a foglalásoknál). A lapozás közbeni törlés miatt kimaradó elem ellen nincs
külön védelem: azt a következő frissítés hozza.

### HJ-028 · S2 · import (időzóna) · javítva (jelzés), élő ellenőrzés hátra
**Mi a hiba:** az importcsomag és a szkript a repülőtér időzónájában írja az időt a FlightLogger ablakába, a FlightLogger
viszont a kulcs tulajdonosának foglalási időzónája (`bookingTimeZone`) szerint értelmezheti. A program ezt le is kéri, de
nem veti össze; eltérésnél minden felvitt foglalás 1–2 órával eltolódhat, jelzés nélkül.
**Mikor jön elő:** a FlightLogger-profil időzónája eltér a repülőtérétől. Gyanú: hogy a webes ablak ezt használja-e, élőben
nincs ellenőrizve.
**Bizonyíték:** `tests/feltaras/adat-import.test.ts` – `it('HJ-028: …')` (javításig `it.fails`) (a jelzés hiánya).
**Gyökérok:** `refresh.ts:189`, `:197` (csak a `viewer.id` kerül felhasználásra), `importBookings.ts:200–204`.
**Érintett követelmény:** FLI-02, FLI-06, ALP-04
**Javaslat:** eltérésnél figyelmeztetés a frissítéskor (és a felhasználó egyszeri élő ellenőrzése a FlightLoggerben).
**Döntés / állapot:** javítva a jelzés (814df3d, 2026-12-05); élő ellenőrzés hátra. A frissítés figyelmeztet, ha a kulcs
tulajdonosának foglalási időzónája a hét valamely pillanatában más helyi időt ad, mint a repülőtéré
(`bookingTimeZoneWarning`; a fel nem ismert, nem IANA-név és a városnév-egyezés nem jelez). Koncepció FLI-06 kiegészítve.
A felhasználó egyszeri élő ellenőrzése még kell: ha a FlightLogger webes ablaka a böngésző vagy a repülőtér idejét
használja, a jelzés felesleges, és kivehető.

### HJ-029 · S2 · felület/mentés (state.tsx) · javítva
**Mi a hiba:** ha az oktató megjegyzést ír egy foglaláshoz a Tervezeten, és a mezőből kilépés nélkül bezárja az
alkalmazást, a megjegyzés elvész; ugyanígy minden módosítás, ha a bezárás 300 ms-on belül jön. Hétváltás után egy effekt
`updatePlan`-je az előző hét függő mentését is törölheti. Hibaüzenet nincs.
**Mikor jön elő:** megjegyzés, majd ⌘Q vagy ablakbezárás; bármely módosítás és 300 ms-on belüli bezárás.
**Bizonyíték (levezetés):** `DraftView.tsx:779` (a megjegyzés csak `onBlur`-re kerül a tervbe); `state.tsx:367–381` (egy
közös, elvethető 300 ms-os időzítő, hétre bontás nélkül); a `src` alatt nincs `beforeunload`/`pagehide`/`before-quit`
kiürítés (ellenőrizve).
**Érintett követelmény:** 4. fejezet (helyben tárolt tervezet), TRV-07, TRV-09
**Javaslat:** hetenkénti függő mentés, amely hétváltáskor és bezáráskor azonnal kiíródik; a megjegyzés gépelés közben is
(késleltetve) frissüljön.
**Döntés / állapot:** javítva (2d6bfac, 2026-12-04). A függő mentés hetenként külön van
(`src/renderer/src/pendingSaves.ts`): más hét módosítása nem veti el, hétváltáskor azonnal kiíródik. Bezáráskor (ablak
bezárása, ⌘Q) a főfolyamat megkéri a felületet a kiürítésre (`src/main/closeGuard.ts`, `onCloseRequest`), és legfeljebb
3 mp-et vár; a felület előbb kilép a fókuszban lévő mezőből (így a megjegyzés `onBlur`-je a tervbe írja), aztán kiírja a
függő mentéseket, és a folyamatban lévőket is megvárja. A megjegyzés gépelés közbeni mentése elmaradt: a mező a
megjegyzéssel együtt csatolódik újra, ez gépelés közben a fókuszt vinné el; a bezáráskori kilépés ugyanazt fedi le. A
frissítő és a DEV újraindítás `app.exit`-tel lép ki, arra a kiürítés nem vonatkozik. Tesztek:
`tests/renderer/pendingSaves.test.ts`, `tests/main/closeGuard.test.ts`.

### HJ-030 · S2 · felület/döntések visszavonása (DilemmaWizard) · javítva
**Mi a hiba:** dupla kattintásra (vagy két gyors visszavonásra) a „visszavonás” a kiválasztott döntés mellett a mögötte
állót is csendben törli; a „Megdőlt döntések törlése” régi terv indexeivel rossz döntést törölhet.
**Mikor jön elő:** két kattintás, mielőtt az első előnézete (egy teljes tervezés) visszaér.
**Bizonyíték (levezetés):** `DilemmaWizard.tsx:161–178` – az `undo(index)` egy `await` után index szerint töröl a közben
megváltozott listából (ellenőrizve); `:180–183` – a `dropBroken` a megjelenített eredmény indexeivel szűr.
**Érintett követelmény:** TRV-12, 9.3
**Javaslat:** a törlés a döntés értékére hivatkozzon, ne indexre; futás alatt a link tiltva; a `dropBroken` csak friss
eredményre fusson.
**Döntés / állapot:** javítva (3bddbe6, 2026-12-04). A visszavonás és a „Megdőlt döntések törlése”
a döntést a tartalma szerint törli (`src/core/draft/decisionList.ts`, `withoutDecisions`): a már nem szereplő döntés
mást nem töröl. A visszavonás próbaszámolása alatt a többi visszavonás és a törlés tiltva. A megdőlt döntések címkéje és
törlése a megjelenített terv saját döntéslistájából (`resultDecisions`) számol, így elavult eredménynél sem mutat
másik döntésre. Teszt: `tests/core/draft/decisionList.test.ts`; az előnézetben a dupla kattintás egy döntést vont vissza.

### HJ-031 · S2 · felület/„döntse el a rendszer” (state.tsx) · javítva
**Mi a hiba:** kétszeri gombnyomásra (vagy közbeni kézi döntésre) ugyanazok az automatikus döntések kétszer kerülnek a
listába: az oktató „Megdőlt döntések” hibalistát lát olyanokról, amelyeket nem ő hozott (a H13-as forgatókönyvben 6). Ha a
számolás alatt hetet vált, az előző hét döntései a másik hétre kerülnek.
**Mikor jön elő:** kétszeri kattintás, mielőtt az első futás visszaér (akár 25 tervezési kör), kézi döntés vagy hétváltás
közben.
**Bizonyíték:** `state.tsx:523–527` (a hívás pillanatának bemenetéből számol, őrzés nélkül fűz), a gomb nem tiltódik
(`DilemmaWizard.tsx:135–137`, `:202`).
**Érintett követelmény:** H13, 9.3, TRV-12
**Javaslat:** futásjelző (a gomb tiltva), és hozzáfűzés csak akkor, ha a hét és a döntéslista azonos azzal, amire a
számolás készült.
**Döntés / állapot:** javítva (3bddbe6, 2026-12-04). Futás közben a gomb tiltva („A rendszer
dönt…”), és újabb hívás nem indul; az eredmény csak akkor kerül a tervezetbe, ha a hét és a döntéslista (tartalom
szerint, `sameDecisions`) a számolás óta nem változott – különben elmarad, és a gomb újra megnyomható.

### HJ-032 · S2 · felület/hétváltás (state.tsx) · javítva (levezetés)
**Mi a hiba:** gyors, kétszeri hétváltásnál a fejléc az egyik hetet, a tervezet vagy az adat egy másikat mutathat; a
módosítás a fejlécben látottól eltérő hét fájljába mentődhet, és a „Frissítés” nem segít.
**Mikor jön elő:** dupla kattintás a „›” gombra, miközben a főfolyamat elfoglalt, és a két hét fájljai eltérő idő alatt
töltődnek be.
**Bizonyíték (levezetés):** `state.tsx:274–311` – a `loadWeek` négy egymás utáni IPC-hívást vár, majd sorszám nélkül
állítja a tervet és az adatot (sorszám csak a `loadData`-ban van, `:233`); `weekTag.tsx:18–27`.
**Érintett követelmény:** U7, H24
**Javaslat:** a `loadWeek` saját sorszámmal, minden `await` után leáll, ha közben újabb hétváltás indult.
**Döntés / állapot:** javítva (36af8fe, 2026-12-05). A `loadWeek` saját sorszámot kap (`weekToken`); a három tervezet-
betöltés és a gyorsítótárazott adat betöltése után leáll, ha közben újabb hétváltás indult, így a korábbi hét később
érkező tervezete, zárolásai és adata nem írja felül az újabbat (az adat letöltését a `loadData` sorszáma már védte).
Bizonyíték továbbra is levezetés (a felület időzítése node-ban nem tesztelhető); a böngészős előnézetben a gyors
oda-vissza léptetés után a fejléc és a tervezet ugyanazt a hetet mutatja, konzolhiba nincs.

### HJ-033 · S2 · felület/import utáni frissítés (state.tsx) · javítva
**Mi a hiba:** automatikus módban, miután az oktató a FlightLoggerben elmentette az importált foglalásokat és visszatér, a
tételek gyakran „felviendő” állapotban maradnak, és a „Mind a FlightLoggerbe” újra felkínálja őket: kettős felvitel
veszélye, amit az FLI-08 épp kizárna.
**Mikor jön elő:** mentés előtt egyszer visszanéz (ez frissítést indít), majd a mentés után 30 mp-en belül, vagy amíg az a
frissítés fut, tér vissza.
**Bizonyíték (levezetés):** `state.tsx:687–694` – a fókuszeseményt elveti, ha frissítés fut, vagy 30 mp-en belül volt;
pótló frissítés nincs (`:709–719` csak 60 perc után és csak figyelendő hétnél, lásd HJ-044).
**Érintett követelmény:** FLI-08, FLI-17
**Javaslat:** az elnyelt eseményből késleltetett frissítés a korlát lejártakor, és a futó frissítés után még egy, amíg van
nyitott importtétel.
**Döntés / állapot:** javítva (502dbd8, 2026-12-04). A döntés a `src/renderer/src/importRefresh.ts`-be került:
a korláton (30 mp) belüli visszatérés a korlát lejártakor pótlódik; a futó letöltés alatti visszatérés után a letöltés
végén (a korlátot tartva) még egyszer frissít; ha közben nem marad nyitott importtétel, a pótlás elmarad. Teszt:
`tests/renderer/importRefresh.test.ts`.

### HJ-034 · S3 · motor/fix időpontok ütközése (plan) · javítva
**Mi a hiba:** fix ütközésnél a dilemma b megtartását ajánlja (mert b helye a jobb), a tervezetben mégis a áll, b pedig
foglalatlan; a „Miért ide?” és a foglalatlan lista félrevezető.
**Bizonyíték:** `tests/feltaras/motor-plan.test.ts` – `it.fails('HJ-034: …')`.
**Gyökérok:** `plan.ts:475` mindig b-t zárja ki, a `keepB` (`:485`) csak az ajánlást állítja.
**Érintett követelmény:** 9.1, 9.3
**Javaslat:** ha a `keepB` igaz, a kizárt igény a legyen (a HJ-011-gyel együtt).
**Döntés / állapot:** javítva (a070a53, 2026-12-05). A fix ütközésnél a dilemma ajánlása dönti el, melyik igény maradjon foglalatlan: ha az ajánlás b-t tartaná meg, az a kerül ki, így a tervezet és a „Miért ide?” az ajánlással egyezik. A HJ-011 (a be nem férő fix igény ajánlása) külön, a „3+” S2-k között marad.

### HJ-035 · S3 · motor/terv stabilitása (context) · javítva
**Mi a hiba:** újratervezéskor a „terv stabilitása” a foglalás kezdetét (benne a motorpróbával) hasonlítja: ugyanaz a
repülési idő 0,6, a motorpróbával korábbi viszont 1 pontot kap; a helyén maradás előnye elvész, a „Miért ide?” félrevezető.
**Mikor jön elő:** van előző terv, és megváltozott, hogy a repülés a gép napi első repülése-e (vagy a briefing hossza).
**Bizonyíték:** `tests/feltaras/motor-kiertekeles.test.ts` – `it.fails('HJ-035: …')`.
**Gyökérok:** `context.ts:1387–1399` (`prevStart === t.startMs`).
**Érintett követelmény:** 7.3, SZB-05
**Javaslat:** repülésnél a repülés kezdete, elméletnél a kezdés legyen az összevetés alapja.
**Döntés / állapot:** javítva (ea8d573, 2026-12-05). Repülésnél a repülés kezdete (`flightStart`), elméletnél a kezdés az összevetés alapja; a motorpróba és a briefing hossza nem rontja a „Terv stabilitása” részpontot. A hét közbeni figyelésben a motorpróba miatt eltolódó FlightLogger-foglalás mostani helye így már nem „változatlan”, a változatlan repülési idejű javaslat pedig előnyt kap.

### HJ-036 · S3 · motor/gépóra-tartalék (context, maintenance) · javítva
**Mi a hiba:** a FlightLoggerben rögzített (50/100/200 órás) karbantartás után a „gépóra-tartalék” részpontja a régi,
elfogyott keretből számol, így a frissen karbantartott gép 0 pontot kap, és a motor másik gépet választ (a vetített
karbantartás utáni repülés viszont 1-et kap).
**Bizonyíték:** `tests/feltaras/motor-kiertekeles.test.ts` – `it.fails('HJ-036: …')`.
**Gyökérok:** `maintenance.ts:85` (rögzített karbantartásnál nincs ablak), `context.ts:379–380`.
**Érintett követelmény:** SZB-06, 7.6, Q8, A9
**Javaslat:** a vetítés a rögzített karbantartás végét is adja vissza, és utána 1 legyen a részpont.
**Döntés / állapot:** javítva (fc78b61, 2026-12-05). A vetítés a rögzített karbantartás végét is visszaadja (`scheduledEnd`); az utána induló repülés tartalék-részpontja 1, mint a várható karbantartás utáninál.

### HJ-037 · S3 · szabad helyek (openings) · javítva
**Mi a hiba:** a helykeresés és a „van még hely” jelzés repülésre bizonytalan vagy ismeretlen idejű helyet is kínál, a
visszahozás viszont ugyanezért nem javasol; az Indítópult szerint „férne be repülés”, a „Van még hely?” ablak szerint
„repülésnél repülhető időben”, és egyik sem igaz.
**Bizonyíték:** `tests/feltaras/figyeles-helyek.test.ts` – `it.fails('HJ-037: …')`.
**Gyökérok:** `openings.ts:186–187` (csak a nem repülhetőt zárja ki), szemben a `weekWatch.ts:619`-cel.
**Érintett követelmény:** KIT-01, KIT-07, KIT-08
**Javaslat:** repülésnél csak a repülhető hely számítson; ha az ismeretlen idő szándékos, a koncepció és a felületi szöveg
mondja ki.
**Döntés / állapot:** javítva (11fc9cb, 2026-12-05). A helykeresés (és vele a „van még hely” jelzés) repülésnél csak repülhető idejű helyet fogad el (KIT-01), a visszahozott igény lehetőségénél is, ahogy a hét közbeni visszahozás.

### HJ-038 · S3 · figyelés és szabad helyek (időtáv) · javítva
**Mi a hiba:** a „következő 2 nap” kétféleképpen számít: a visszahozás naptári napokban (akár kb. 72 óra), a „van még hely”
gördülő 48 órában; óraátállítás hetén a 48 óra nem is 2 nap.
**Bizonyíték (levezetés):** `weekWatch.ts:617` (`leadDays` naptári), `openings.ts:168` (`nowMs + days × 24 óra`).
**Érintett követelmény:** KIT-07, 7.4
**Javaslat:** egységes időtáv naptári napokban, a `zoned.ts` segédfüggvényeivel.
**Döntés / állapot:** javítva (11fc9cb, 2026-12-05). A helykeresés időtávja naptári napokban számol, mint a visszahozás (`leadDays`): ma és a következő 2 nap, óraátállításkor is; a felület szövege „ma és a következő 2 napban”.

### HJ-039 · S3 · figyelés (csapat áthelyezése) · javítva
**Mi a hiba:** ha a csapat gépe kiesik, a figyelés nem javasolhatja ugyanazt a kezdést egy másik gépen, hanem más időre
teszi a csapatot (minden növendéket értesíteni kell).
**Bizonyíték:** `weekWatch.ts:525` – minden azonos kezdésű jelöltet kizár, géptől függetlenül (az egyéni ág a gépet is
nézi, `:233`). Nincs igazolva, hogy a másik gépen azonos kezdéssel tiszta lenne.
**Érintett követelmény:** TRV-15, KBR-11
**Javaslat:** a szűrő csak a mostani kezdés és a mostani gépek együttesét zárja ki.
**Döntés / állapot:** javítva (d6b6539, 2026-12-05). A gyanút a `tests/feltaras/figyeles-helyek.test.ts` próbája igazolta (javítás előtt a p2-n 30 perccel később). A csapat figyelése csak a mostani helyet (ugyanaz a kezdés, minden tag a mostani gépén) zárja ki, így kieső gépnél ugyanabban az időben másik gépre is javasolhat.

### HJ-040 · S3 · limitek bemenete (oktatói feladatszám) · javítva
**Mi a hiba:** az oktató már lerepült feladatai kétszer számítanak a feladatszám-limitben (hamis túllépés, a terv
dilemmára vagy más napra tolódik).
**Mikor jön elő:** csak ha a felhasználó oktatói `taskCount` szabályt vesz fel (alapból nincs), hét közbeni
újratervezéskor.
**Bizonyíték:** `tests/feltaras/szabalyok-idojaras.test.ts` – `it.fails('HJ-040: …')` („5 db / 3 db” 2 lerepült + 1 tervezett).
**Gyökérok:** `context.ts:501` (`instructorFlights` feladatként), `:511` (a múltbeli foglalás feladata is igaz marad).
**Érintett követelmény:** LIM-01, LIM-06
**Javaslat:** a két ágat egységesen: egy repülés egyszer számítson feladatnak.
**Döntés / állapot:** javítva (fb1b3e6, 2026-12-05). A múltbeli foglalás nem számít feladatnak, ha a repülése már a repülések (block time) között van; a repüléssel nem fedett múltbeli foglalás továbbra is az.

### HJ-041 · S3 · limitek szövege (labels) · javítva
**Mi a hiba:** kis túllépésnél az üzenet önellentmondó: „Limit túllépés – …: 100 óra / 100 óra”, pihenőnél „12 óra pihenő,
legalább 12 óra kell”.
**Mikor jön elő:** 3 percnél kisebb túllépés vagy hiány (a perces pontosságú múltbeli block time mellett reális).
**Bizonyíték:** `tests/feltaras/szabalyok-idojaras.test.ts` – `it.fails('HJ-041: …')`.
**Gyökérok:** `src/core/limits/labels.ts:32` (tizedórára kerekít).
**Érintett követelmény:** H23, 8.4
**Javaslat:** túllépésnél óra:perc, vagy kerekítés a túllépés (pihenőnél a hiány) irányába.
**Döntés / állapot:** javítva (fb1b3e6, 2026-12-05). Ha a tizedórára kerekítés eltüntetné a különbséget, az érték percre pontos, a túllépés (pihenőnél a hiány) irányába kerekítve: „100 óra 2 perc / 100 óra”, „11 óra 58 perc pihenő, legalább 12 óra kell”.

### HJ-042 · S3 · adatfrissítés (429 kezelése) · javítva
**Mi a hiba:** az első 429 után a már futó (legfeljebb 3) kérés a közös várakozás végén egyszerre próbálkozik újra, újabb
429-eket kap, és egy rész kimaradhat (a HJ-003 egyik kiváltója).
**Bizonyíték:** `tests/feltaras/adat-import.test.ts` – `it.fails('HJ-042: …')`.
**Gyökérok:** `client.ts:182–184` (csak az új helyfoglalást korlátozza), `:268–276`.
**Érintett követelmény:** ADT-01..05
**Javaslat:** 429 után az újrapróbálás is a sorba álljon, egyesével.
**Döntés / állapot:** javítva (bd57b68, 2026-12-05). A 429-et kapott kérés a várakozás előtt felszabadítja a helyét, és újra beáll a sorba: a korlátozás után a már futó kérések is egyesével próbálkoznak újra.

### HJ-043 · S3 · import-szkript (Tampermonkey) · gyanú (levezetés)
**Mi a hiba:** ha az oktató megnyomja a Create gombot, a FlightLogger hibát jelez, és az ablakot mentés nélkül bezárja, a
szkript a tételt „mentve”-nek jelöli; az újra bemásolt csomagból kihagyja, és kézi „Vissza” nélkül elakad.
**Bizonyíték (levezetés):** `tools/tampermonkey/flightlogger-import.user.js:1018` (bármely Create-kattintás), `:987–995`
(bezáráskor „created”), `:1000–1002`, `:286` (újraimportnál kihagyja).
**Érintett követelmény:** FLI-06, FLI-07, FLI-08
**Javaslat:** „mentve” csak akkor, ha új foglalásblokk jelent meg; különben „ellenőrizendő”, amelyet az újraimport visszaállít.
**Döntés / állapot:** gyanú (élő ellenőrzés a FlightLoggerben).

### HJ-044 · S3 · felület/figyelendő hét (planInput) · javítva
**Mi a hiba:** ha egy hét igényei csak az importcsomaggal mentek ki a FlightLoggerbe (elmélet, feladat nélküli repülés), a
program az órás háttérfrissítésnél és a másik hét figyelésénél nem tekinti figyelendőnek; a felvitt foglalások csak kézi
frissítéssel válnak rögzítetté.
**Bizonyíték:** `tests/feltaras/felulet-allapot.test.ts` – `it.fails('HJ-044: …')`.
**Gyökérok:** `src/renderer/src/planInput.ts:92–100` (nem nézi az `exportedSlots`-ot); hívók: `state.tsx:643`, `:714`.
**Érintett követelmény:** FLI-08, TRV-15
**Javaslat:** a `hasWatchable` vegye figyelembe a nem üres `exportedSlots`-ot.
**Döntés / állapot:** javítva (48cb811, 2026-12-05). A `hasWatchable` a nem üres `exportedSlots`-ot is figyelendőnek veszi.

### HJ-045 · S3 · felület/idővonal (DraftView, DST) · javítva
**Mi a hiba:** az óraátállítás vasárnapján a Tervezet napi idővonalán minden foglalás egy órával elcsúszva látszik az
óraskálához és az időjárássávhoz képest (márciusban korábbra, októberben későbbre); a buborék szövege helyes.
**Bizonyíték (levezetés):** `DraftView.tsx:114–115`, `:151`, `:341` – a hely a helyi éjfél óta eltelt valós percekből
számolódik, a skála helyi órákat feltételez.
**Érintett követelmény:** 9.5
**Javaslat:** a helyzet a helyi percből (`localParts`) számolódjon.
**Döntés / állapot:** javítva (66a6bf4, 2026-12-05). Az idővonal helyzete (és a napszak-sávok) a helyi percből számol; a napon átnyúló foglalás a valós napvégig vizsgált. Bizonyíték továbbra is levezetés (a felület node-ban nem renderelhető); más napokon a kép változatlan.

### HJ-046 · S3 · karbantartási fotó (magától mentés, felület) · javítva
**Mi a hiba:** ha az oktató a visszaszámlálás alatt egy ellenőrizendő sort szerkeszt (ahogy a kártya kéri), a lebegő
értesítés szó nélkül eltűnik, és a biztos sorok sem mentődnek. Enyhítés: az ERF-05 ezeket a gépeket továbbra is bekéri.
**Bizonyíték (levezetés):** `aircraftHoursCard.tsx:445`, `:456` (`stopCountdown()`), `:208`.
**Érintett követelmény:** ERF-04
**Javaslat:** szerkesztéskor a biztos sorok mentődjenek külön, vagy az értesítés váltson „Megállítva – mentsd a kártyán” állapotra.
**Döntés / állapot:** javítva (7fa4b6f, 2026-12-05). Szerkesztéskor csak a szerkesztett gép kerül ki a magától mentésből (átnézendő lesz, a kártyán a kézi értékkel menthető), a többi biztos sor visszaszámlálása folytatódik; ha nem marad biztos sor, az értesítés eltűnik (`withoutAircraft`, teszttel).

### HJ-047 · S3 · elvarratlan szál (NOV-07) · elvetve
**Mi a hiba:** a koncepció szerint növendékenként megadható a briefing preferált időtartama (NOV-07, MVP), de a növendék
beállításai között ilyen mező nincs; a briefing a feladatból, a globális alapértékből vagy igényenként kézzel jön. A
`tests/core/config/operations.test.ts` „…(NOV-07, NOV-08, NOV-12)” tesztje a briefinget nem vizsgálja, így a nyomkövetés
tévesen lefedettnek mutatja.
**Bizonyíték:** `src/core/config/schema.ts` – a `student` objektumban nincs briefing-mező.
**Érintett követelmény:** NOV-07
**Javaslat:** dönteni kell: megvalósítás (növendéki alapérték a feladat nélküli igény briefingjéhez), vagy a koncepcióban
„Elvetve: a feladat és a kézi megadás lefedi”.
**Döntés / állapot:** elvetve (a felhasználó döntése, 2026-12-05): a NOV-07 a koncepcióban „Elvetve”, mert a feladat
briefing-ideje, az alapérték és az igényenkénti kézi megadás lefedi. A félrevezető tesztnévből a NOV-07 kikerült
(`tests/core/config/operations.test.ts`).

### HJ-048 · S3 · felület/Figyelmeztetések képernyő · javítva
**Mi a hiba:** a képernyő a javaslatok figyelmeztetéseit négy csoportba gyűjti, de a javaslathoz tartozó `missingData`
(„Nincs előrejelzés az útvonal repülőterére: …”) egyikbe sem kerül, ezért ott nem látszik.
**Bizonyíték:** `src/renderer/src/screens/WarningsScreen.tsx:14–17`, `src/core/engine/context.ts:1315`.
**Érintett követelmény:** SZB-19, A6
**Javaslat:** a „Hiányzó adat” csoport a `missingData`-t is gyűjtse (vagy egy „egyéb” csoport mindent).
**Döntés / állapot:** javítva (e85022d, 2026-12-05). A „Hiányzó adat” csoport a `missingData`-t is gyűjti, és ami egyik csoportba sem tartozik, egy „Egyéb” csoportba kerül.

### HJ-049 · S3 · súgó (heti rutin) · javítva
**Mi a hiba:** a súgó „Heti rutin” pontja szerint a rögzítés „tételenként »rögzítettnek jelölöm«”; az alap, automatikus
importmódban (FLI-17) ilyen gomb nincs, csak kézi módban.
**Bizonyíték:** `src/renderer/src/help/helpContent.ts:912`; `RecordingList.tsx:499` (`actions: manual ? … : …`).
**Érintett követelmény:** FLI-17
**Javaslat:** „Rögzítés a FlightLoggerben: importtal (alap); kézi módban tételenként »rögzítettnek jelölöm«”.
**Döntés / állapot:** javítva (e85022d, 2026-12-05). A heti rutin: „Rögzítés a FlightLoggerben: importtal (alap); kézi módban tételenként »rögzítettnek jelölöm«”.

### HJ-050 · S3 · rögzítés (ADT-08) · javítva
**Mi a hiba:** az ADT-08 szerint rögzítés előtt a program összeveti a tervet a FlightLogger friss állapotával. A rögzítési
lista a legutóbbi frissítéssel veti össze; az import megkezdése előtt nincs sem automatikus frissítés, sem figyelmeztetés
régi adatra (a felület csak az utolsó frissítés idejét mutatja, ALP-08).
**Bizonyíték:** `RecordingList.tsx` – a szövegek „a legutóbbi frissítés szerint”; frissítés csak az import után van (FLI-08).
A felületi bejárás erősítse meg.
**Érintett követelmény:** ADT-08, ALP-08
**Javaslat:** az import megnyitásakor, ha az adat X percnél régebbi, frissítés vagy jól látható figyelmeztetés.
**Döntés / állapot:** javítva (680aa02, 2026-12-05). A gyanút a kódolvasás igazolta (a másolás az adat korától függetlenül történt). 15 percnél régebbi adatnál a „Mind a FlightLoggerbe” előbb frissít („Frissítés, utána import”), a másolás egy újabb kattintással jön; ha a frissítés nem lehetséges, az „Import a mostani adattal” hivatkozás a régi adattal másol. Ellenőrizve a böngészős előnézetben.

### HJ-051 · S4 · motor/éjszakai feladat repülőtér nélkül (context) · megerősítve
**Mi a hiba:** ha nincs megadva repülőtér (főleg az első beállítás előtt), az éjszakai feladat szó nélkül délelőttre is
kerülhet; a nappali ugyanilyenkor kizáró jelzést kap (H03).
**Bizonyíték:** `tests/feltaras/motor-kiertekeles.test.ts` – `it.fails('HJ-051: …')`.
**Gyökérok:** `context.ts:1247–1252` (szürkületi adat nélkül kimarad az ellenőrzés).
**Érintett követelmény:** SZB-12, H03
**Javaslat:** ismeretlen szürkületnél `night` kizáró jelzés.
**Döntés / állapot:** megerősítve.

### HJ-052 · S4 · hálózat (allowedFetch, ALP-02) · megerősítve
**Mi a hiba:** az engedélyezési lista az Open-Meteo felé tetszőleges lekérdezési paramétert átenged; a CLAUDE.md 5. pontját
(csak koordináta, időablak, modellnév) csak a hívó tartja be, a kapu nem. Jelenleg nincs szivárgás.
**Bizonyíték:** `tests/feltaras/adat-import.test.ts` – `it.fails('HJ-052: …')`; a METAR-kérés idegen paraméterrel megáll.
**Gyökérok:** `src/main/net/allowedFetch.ts:67–73` (nincs `queryParams` szabály).
**Érintett követelmény:** ALP-02
**Javaslat:** `queryParams` minta az `openMeteo.ts` által használt paraméterekre.
**Döntés / állapot:** megerősítve.

### HJ-053 · S4 · motor/model (halott értékek) · megerősítve
**Mi a hiba:** a `blockedPeriod` és a `bookingBlockedByFlightLogger` figyelmeztetés-fajtát semmi nem állítja elő (a tiltott
időszak kizáró kód lett). A `lowAttendance` dilemma és a `minClassAttendancePct` az SZB-09 („2. kör”) előkészítése, maradhat.
**Bizonyíték:** `src/core/model/planning.ts` `WarningKind`; előállító nincs a `src/` alatt.
**Javaslat:** a 3. fázisban törölni (viselkedést nem változtat).
**Döntés / állapot:** megerősítve.

### HJ-054 · S4 · követelmény-nyomkövetés · megerősítve
**Mi a hiba:** 14 MVP-követelmény meg van valósítva, de az azonosítója a kódban nem szerepel (ALP-01, ALP-04, FLI-06,
FLI-07, FLI-10, FLI-13, FLI-15, FLI-16, KIT-02, LIM-04, SZB-07, SZB-18, TRV-05, TRV-11); 31-nek nincs megjelölt tesztje.
Ezek közül a motor szempontjából fontosak: LIM-03, LIM-06, SZB-03, TRV-03, ADT-06, ALP-08, KIT-06, TRV-18.
**Bizonyíték:** `bash .claude/skills/fb-szalak/kovetes.sh --csak-hianyos`.
**Javaslat:** az azonosítók a megvalósító kódba és a meglévő tesztek nevébe; a motorbelieknek célzott teszt (a 3. fázis
szakaszonkénti tesztjeivel együtt).
**Döntés / állapot:** megerősítve.

### HJ-055 · S2 · motor/döntések visszajátszása és gépóra-keret (plan, context) · javítva
**Mi a hiba:** a verseny ajánlott válaszát (vagy a térképről választott helyet) visszajátszva „a választott hely már
nem szabad (a gépben 1 óra maradna a karbantartásig, a biztonsági puffer 2 óra …). A döntés megdőlt” üzenet jön, és a
dilemma visszatér, holott a motor ugyanezt a helyet tisztának találta. A „döntse el a rendszer” gomb ezt ismételte
(HJ-009).
**Mikor jön elő:** a választott repülés azért fér a gép keretébe, mert a várható karbantartás elé kerül: a motor a
gépre korábbra tett repülései miatt a keret előbb fogy el, a várható karbantartás a választott hely elé esik, utána a
keret újraindul. Visszajátszáskor (1. lépés) ezek a motor által tett repülések még nincsenek a terven, így maga a
választott repülés lépi át a határt (2026-12-04, a HJ-008 javítása közben, a `randomWorld(43)` és `(74)` vizsgálatakor).
**Bizonyíték:** `tests/feltaras/motor-plan.test.ts` – `it('HJ-055: …')` (`randomWorld(74)`, f3; javításig `it.fails`).
**Gyökérok:** a gépóra-keret (`context.ts` `#maintenanceCheck`) a vizsgálat pillanatának tervéből vetíti a
karbantartást; a kézi döntés viszont a mohó kör előtt kerül helyre. Rokona a HJ-008 (ott a motorpróba függ a később
elhelyezett korábbi repüléstől).
**Érintett követelmény:** SZB-06, TRV-06, 9.3, H08
**Javaslat:** a HJ-008 mintájára a visszajátszott döntés keret-ellenőrzése ideiglenes legyen (a mohó kör után, a végleges
terv mellett dőljön el; ha ott sem fér bele, a döntést szigorúan kell újranézni). Előtte érdemes eldönteni, hogy a
csak tervezett (nem rögzített) repülések miatt előrehozott, várható karbantartás utáni „újrainduló” keretre szabad-e
egyáltalán tervezni (SZB-06).
**Döntés / állapot:** javítva (4e5a0b8, 2026-12-04). A felhasználó döntése (2026-12-04): a keret-ellenőrzés is ideiglenes,
mint a HJ-008-nál. Az 1. lépésben a figyelmeztetés vállalása nélküli döntés keret-sértése nem kizáró
(`EvaluateOptions.provisionalBudget`, a sértés az `Evaluation.provisionalReserve` mezőbe kerül); a vállalt döntésnél a
keret eddig sem döntött. A mohó kör után a döntést a végleges terv mellett nézzük újra: ha ott is sérti a keretet, a
`plan()` a döntést szigorúan nézi újra (a HJ-008 újranézése, `firm`), és az a javítás előtti üzenettel megdől. Új teszt:
egyedül a keretet túllépő döntés továbbra is megdől. A csapatdöntések (KBR-07) együttes újraértékelése, ahogy a HJ-008-nál,
nem változott. Aranyminta: csak a `randomWorld(74)` két terve (f3 döntése megáll, ezért a mohó kör f3 mellett fut: f9
péntek 9:45-re kerül, a „nincs hely” akadályszámai nőnek; f3 `longNoFly` és `instructorLoad` részpontja a végleges terv
szerinti).

### HJ-056 · S3 · felület/Heti igények (routeEditor) · javítva
**Mi a hiba:** az igény szerkesztőjében a „Helyi / Útvonal” választó címkéje „Feladat:”, miközben ugyanebben a
szerkesztőben a „feladat” a képzési feladatot jelenti (⟳ Automatikus: I./3. …, „Feladat szerint” briefing). Az oktató azt
hiheti, hogy itt a feladatot választja.
**Bizonyíték (bejárás, 2026-12-05):** Heti igények → egy növendék igényének lenyitása; `src/renderer/src/components/routeEditor.tsx:48`.
**Érintett követelmény:** U-terminológia (igény, feladat), 9.2
**Javaslat:** a címke legyen „Repülés típusa:” (vagy „Útvonal:”), a lehetőségek maradnak: „Helyi”, „Útvonal”.
**Döntés / állapot:** javítva (22aeccb, 2026-12-05). Az útvonal-szerkesztő címkéje „Repülés típusa:” („Feladat:” helyett).

### HJ-057 · S3 · felület/Heti igények (üres hét) · javítva
**Mi a hiba:** az üres hét szövege „Kattints bal oldalt egy növendékre…”, de keskenyebb ablakban (kb. 1000 px alatt) a
növendéklista a kártya fölé kerül, így „bal oldalt” nincs semmi.
**Bizonyíték (bejárás, 2026-12-05):** Heti igények üres héten, 800 px széles ablakban (képernyőkép a bejáráskor).
**Érintett követelmény:** 9.2
**Javaslat:** helyfüggetlen szöveg: „Kattints egy növendékre a Növendékek listában, vagy vedd fel mindenkit egyszerre…”.
**Döntés / állapot:** javítva (22aeccb, 2026-12-05). Az üres hét szövege: „Kattints egy növendékre a Növendékek listában…” (a „bal oldalt” helyett).

### HJ-058 · S2 · felület/Tervezet (stabilitás elfogadás előtt) · elvetve
**Mi a hiba:** a terv elfogadása előtt egyetlen kézi mozgatás az egész hetet átrendezheti. A bejárásban Anna keddi
repülését a → billentyűvel 15 perccel későbbre tettem. Erre az elmélet hétfő 08:00-ról kedd 11:00-ra ugrott, Ferenc és
Dávid keddi repülése máshová került, a nyitott dilemmák száma 7-ről 8-ra nőtt, a figyelmeztetéseké 10-ről 8-ra csökkent,
és a fizetett idő 20:00-ról 19:00-ra változott. Ráadásul megjelent a „Hét közbeni figyelés: 1 javasolt változtatás” sáv.
A sáv annak az igénynek a visszahozását javasolta, amelyet az oktató egy perccel korábban, a dilemma ajánlására halasztott
el, mert a hétfői elmélet elköltözött. Az oktató a terv átnézése közben azt látja, hogy amihez nem nyúlt, az is mozog.
**Mikor jön elő:** elfogadatlan terv, kézi mozgatás vagy döntés. A terv stabilitásának viszonyítási alapja csak az
elfogadott terv (`previousPlan`, `src/core/draft/weekPlan.ts:423`; koncepció 625. sor: „Tervezett (a motor szabadon
tervezi)”). Elfogadás előtt nincs mihez igazodni, ezért minden újraszámolás szabad újratervezés.
**Bizonyíték (bejárás, 2026-12-05):** Heti igények → Mindenki felvétele, mindenkinek 3 × „+ Igény”, egy elmélet mind a 6
növendékkel → Dilemmák (egy döntés, egy halasztás) → Tervezet → kedd → Anna blokkja, majd a → billentyű.
**Érintett követelmény:** koncepció 625. sor (állapotok), 436. sor (Terv stabilitása), súgó „Tervezet” (a motor azonnal
újraellenőriz)
**Javaslat:** koncepciós döntés kell. Lehetőségek:
(a) elfogadás előtt a legutóbb megmutatott terv legyen a stabilitás alapja (a kézi mozgatás vagy döntés előtti állapot
pillanatképe), így csak az mozdul, aminek muszáj;
(b) maradjon a szabad újratervezés, de a mozgatás után egy sáv mondja meg, mi mozdult még („A mozgatás miatt 3 másik tétel
is új helyre került: … · Visszavonás”).
Az (a) a javasolt, mert a hét közbeni figyelés ugyanígy viszonyít.
**Döntés / állapot:** elvetve (a felhasználó döntése, 2026-12-05): amíg a terv nincs elfogadva, a stabilitás nem számít; az el nem fogadott terv mozgását jelezni sem kell. A leírt viselkedés tehát helyes. Koncepció 9.7 („Állapotok”) kiegészítve.

### HJ-059 · S3 · felület/Dilemmák (kétféle időpont) · javítva
**Mi a hiba:** ugyanaz a hely kétféle időponttal jelenik meg. A dilemma kérdése, a lehetőségek és a Döntések lista a
foglalás kezdését írja (briefinggel együtt), a „Legjobb helyek” gombjai, a térkép kijelölése és a „Kezdés” mező viszont a
repülés kezdését. Ferenc dilemmájában az 1. lehetőség „Foglalás csütörtök 12.10. 08:00”, a térkép gombja ugyanerre a
helyre „csütörtök 12.10. 08:45 · HA-DPA”. Az oktató két különböző helynek hiszi.
**Bizonyíték (bejárás, 2026-12-05):** Dilemmák → „Csak figyelmeztetéssel” dilemma; a kérdés szövege
`src/core/engine/plan.ts:212` (`label(times.startMs)`), a gombok `src/renderer/src/screens/DilemmaWizard.tsx:539`
(`hhmm(c.minutes)`, a repülés kezdete).
**Érintett követelmény:** 9.3 (dilemmák), U-terminológia
**Javaslat:** mindkét helyen mondja ki, melyik időpont ez: a lehetőségben „csütörtök 12.10. 08:00–10:15 (repülés
08:45)”, a gombon „csütörtök 12.10. repülés 08:45 · HA-DPA”. Ugyanígy a Döntések listában.
**Döntés / állapot:** javítva (f567afb, 2026-12-05). A dilemma kérdése, a lehetőségek és a Döntések lista a foglalás idejét adja, mellette a repülés kezdetét („csütörtök 12.10. 08:00–09:45 (repülés 08:45)”); a gombokon is „repülés 08:45”, a mező neve „Repülés kezdete”.

### HJ-060 · S3 · felület/Dilemmák (térkép előválasztása, Legjobb helyek sorrendje) · javítva
**Mi a hiba:** a dilemma térképe nem a kérdésben felkínált helyet választja ki előre, hanem a „Legjobb helyek” elsőjét,
és ez rosszabb lehet. Ferenc „Csak figyelmeztetéssel” dilemmájában a motor csütörtököt ajánlja egy figyelmeztetéssel
(„Kettős foglalás: gép”), a térkép viszont a keddi helyet jelöli ki két figyelmeztetéssel („Kettős foglalás: oktató”,
„Kettős foglalás: gép”). A figyelmeztetéses helyek sorrendjében a figyelmeztetések súlya nem számít, csak a pont. A sor
végén tiltott (piros) helyek is vannak, „Legjobb helyek” cím alatt.
**Bizonyíték (bejárás, 2026-12-05):** Dilemmák → Ferenc dilemmája. A rangsor a `src/core/engine/explore.ts`
`compareCandidates`-ében: állapot, `severity`, akadályszám, pont; a figyelmeztetések súlya nincs benne. A motor a
figyelmeztetéses helyek közül a legenyhébbet választja (`mildestOf`, `plan.ts`). Az előválasztás:
`DilemmaWizard.tsx:480` (`grid.best[0]`).
**Érintett követelmény:** 9.3, H22 (legenyhébb figyelmeztetés)
**Javaslat:** a térkép a dilemma ajánlott (vagy első) lehetőségének helyét válassza ki előre. A figyelmeztetéses helyeket a
motorral azonos módon, a figyelmeztetés súlya szerint rangsorolja (`warningSeverity`), csak utána a pont szerint. A tiltott
helyek külön, „Csak felülbírálással:” felirat alatt legyenek.
**Döntés / állapot:** javítva (f567afb, 2026-12-05). A térkép a dilemma ajánlott helyét jelöli ki; a helyek sorrendje a motoréval azonos (a figyelmeztetés súlya a pont előtt, `warningLevel`), a tiltott helyek külön „Csak felülbírálással:” sorban.

### HJ-061 · S3 · felület/Dilemmák (verseny ugyanannak a növendéknek két igénye között) · javítva
**Mi a hiba:** ugyanannak a növendéknek két igénye között „Verseny” dilemma keletkezik: „Demó Anna – I./3. … és Demó Anna
– I./4. … ugyanarra a helyre pályázik … Ajánlás: … I./3. (előny 0.0 pont)”. Ugyanannál a növendéknél a növendékhez kötött
szempontok egyformák, így az előny mindig 0. A sorrendet a feladatsor amúgy is megköti (ELS-05). Az oktató egy
értelmetlen kérdést kap, és a „0.0 pont” indoklás sem mond semmit.
**Mikor jön elő:** egy növendéknek több igénye van a héten („+ Igény”), és két igénye ugyanarra a legjobb helyre pályázik.
**Bizonyíték (bejárás, 2026-12-05):** Heti igények → mindenkinek „+ Igény” → Dilemmák → „Verseny” dilemma Anna két
igényével; `src/core/engine/plan.ts:871–883`. A 2. lehetőséget választva a sorrend helyes maradt (I./3. kedd, I./4.
szerda), tehát a döntésnek nincs valódi tétje.
**Érintett követelmény:** ELS-03, ELS-05, 9.3
**Javaslat:** ugyanannak a növendéknek az igényei között ne legyen verseny-dilemma: a korábbi feladat kapja a helyet
(ELS-05), a másik a következő legjobbat. Ahol az előny kerekítve 0.0, a szöveg ezt mondja: „a két lehetőség pontra
egyforma”.
**Döntés / állapot:** javítva (1843e25, 2026-12-05). Ugyanannak a növendéknek két igénye között nincs verseny-dilemma: a feladatsor szerint korábbi kapja a helyet (ELS-05), sorrend nélkül a pontban jobb. A 0.0-s előny szövege „a két lehetőség pontra egyforma”. Koncepció 9.3 kiegészítve.

### HJ-062 · S3 · felület/Dilemmák („A többit döntse el a rendszer”) · javítva
**Mi a hiba:** a gomb csak a versenyeket és a standby-t dönti el, a súgó szerint viszont „a maradék dilemmáknál elfogadja
az ajánlott lehetőséget”. A bejárásban a gomb után 7 nyitott dilemma maradt („Nincs hely”), a gomb pedig szürke lett.
Hogy miért, azt csak az egérrel rámutatva megjelenő szöveg mondja meg. Az oktató hibának hiheti.
**Bizonyíték (bejárás, 2026-12-05):** Dilemmák (9 nyitott) → „A többit döntse el a rendszer” → 7 nyitott, 4 döntés;
`src/renderer/src/screens/DilemmaWizard.tsx:216` (`AUTO_RESOLVABLE`); súgó `helpContent.ts:495` és `:929`; koncepció
590. sor („az ajánlásokat alkalmazza”).
**Érintett követelmény:** 9.3, koncepció 590. sor
**Javaslat:** a gomb felirata legyen „Versenyek eldöntése az ajánlás szerint”. Utána egy sáv mondja meg: „2 dilemmát
eldöntöttem; 7 marad neked (figyelmeztetéses vagy nincs hely)”. A súgó két helyen és a koncepció 590. sora ugyanezt
mondja.
**Döntés / állapot:** javítva (f0a1522, 2026-12-05). A gomb neve „Versenyek eldöntése az ajánlás szerint”; futás után sáv mondja meg, hányat döntött el és típusonként mi maradt. Súgó két helyen és koncepció 9.3 frissítve. Ellenőrizve a böngészős előnézetben.

### HJ-063 · S3 · felület/Elméletek (szövegek, időablak) · javítva
**Mi a hiba:** két félreérthető szöveg.
(1) Az időablak-szerkesztőben a nap „Bármely nap”, az összefoglaló viszont „Minden nap 10:00–13:00”, ami ismétlődést
sugall (mintha minden nap lenne óra). Ez repülési igénynél is így van.
(2) Az Elméletek fejléce: „ezek nélkül az elmélet rossz időre kerül”. Úgy is olvasható, hogy rossz időpontra kerül, holott
a repülésre alkalmatlan időjárású órákat jelenti.
**Bizonyíték (bejárás, 2026-12-05):** Elméletek → „+ Elmélet” → Időablak → Mentés;
`src/renderer/src/components/timingEditor.tsx:78` („Minden nap”) és `:195` („Bármely nap”).
**Érintett követelmény:** TRV-02, TRV-03
**Javaslat:** (1) az összefoglaló is „Bármely nap 10:00–13:00” legyen. (2) „…ezek nélkül az elmélet a repülésre
alkalmatlan órákra kerül, megfelelő teremmel.”
**Döntés / állapot:** javítva (22aeccb, 2026-12-05). Az összefoglaló „Bármely nap 10:00–13:00”; az Elméletek fejléce „a repülésre alkalmatlan órákra kerül”.

### HJ-064 · S3 · felület/Tervezet („Miért ide?” és az időablak) · javítva
**Mi a hiba:** ha a motor a megadott (nem kizárólagos) időablakon kívülre teszi az igényt, ennek se oka, se nyoma nem
látszik. A bejárásban az elmélet „bármely nap 10:00–13:00” ablakot kapott, és hétfő 08:00-ra került. A „Miért ide?”
panel szempontjai között az időablak nem szerepel. Az áthelyező térkép szerint az ablakban valóban nem volt szabad hely,
tehát a motor jól döntött, de az oktató ezt nem tudja meg.
**Bizonyíték (bejárás, 2026-12-05):** Elméletek → időablak → Tervezet → az elmélet blokkja. A motorban nincs jelzés az
ablakon kívüli elhelyezésre (`plan.ts`, `bestOf`).
**Érintett követelmény:** TRV-02, TRV-16 (emberi nyelvű indoklás)
**Javaslat:** a „Miért ide?” panelen egy sor: „Az időablakban (bármely nap 10:00–13:00) nem volt tiszta hely; ez a
legjobb azon kívül.” A terv egyben enyhe jelzést is adhat (például „!”).
**Döntés / állapot:** javítva (37413a9, 2026-12-05). A „Miért ide?” panel egy sorban megmondja: „Az időablakban (…) nem volt megfelelő hely; ez a legjobb hely azon kívül.” (kézi és rögzített helynél ezt mondja ki; `outsidePreferredWindows`, teszttel). Ellenőrizve a böngészős előnézetben.

### HJ-065 · S3 · felület/Tervezet (áthelyező térkép az oldalsávban) · javítva
**Mi a hiba:** az „Áthelyezés…” térképe a keskeny jobb oldali panelben nyílik meg. 1280 px széles ablakban ott csak
06 és 13 óra között látszik, a délután egy belső vízszintes görgetés mögött van (a térkép 580 px, a hely 286 px). macOS-en
a görgetősáv rejtett, így az oktató azt hiheti, hogy délután nincs hely.
**Bizonyíték (bejárás, 2026-12-05):** Tervezet → egy foglalás → Áthelyezés…, 1280×800-as ablak.
**Érintett követelmény:** 9.4 (Áthelyezés bármelyik napra)
**Javaslat:** a térkép az idővonal alatt, teljes szélességben (vagy széles párbeszédablakban) nyíljon meg. Másik
lehetőség, hogy a panelben órás oszlopokkal a teljes nap kiférjen.
**Döntés / állapot:** javítva (a6937a2, 2026-12-05). Az áthelyező térkép az idővonal alatt, teljes szélességű kártyán nyílik, megnyitáskor odagörget; 1280 px-en a teljes nap látszik. Ellenőrizve a böngészős előnézetben.

### HJ-066 · S3 · felület/Rögzítési lista (időoszlop) · javítva
**Mi a hiba:** a tételek bal oldali ideje kétféle. A közös briefing csapat tételeinél a repülés ideje (Bence
„10:15–11:15”, mellette „kezdés 09:30, vége 13:05”), az összes többinél a teljes foglalásé (Anna „12:40–15:15”, benne a
13:45-ös repülés). Egy napon belül a kétféle idő keveredik, a sorrend is félrevezető.
**Bizonyíték (bejárás, 2026-12-05):** Rögzítési lista egy kétfős csapattal. `src/renderer/src/screens/RecordingList.tsx:507`
és `:583` (`unit.flightStart`) szemben a `:374`-gyel (`p.slot.start`).
**Érintett követelmény:** KBR-09, 5.10
**Javaslat:** minden tételnél a foglalás ideje álljon bal oldalt (a FlightLogger-foglalás kezdete és vége). A csapattag
sorában a részletek közt: „repülés 10:15–11:15”.
**Döntés / állapot:** javítva (28159e0, 2026-12-05). Minden tételnél a foglalás kezdete és vége áll bal oldalt, a csapattagnál a részletek közt „repülés 10:15–11:15”; a sorrend is a foglalás kezdete szerinti. A csapatsor a böngészős előnézetben nem volt kipróbálható (a szintetikus héten nincs közös feladat).

### HJ-067 · S3 · felület/Rögzítési lista (nyitott dilemmák) · javítva
**Mi a hiba:** a rögzítési lista nem szól arról, hogy a hét egy része még dilemmára vár. A bejárásban 8 dilemma volt
nyitva, a lista mégis „0/16 kész · Mind a FlightLoggerbe (16)” felirattal teljesnek látszott. Az import így hiányos hetet
visz fel, és a hiány csak az oldalsáv jelvényén látszik. Jelzést most csak a FlightLoggerből újratervezésre elengedett
foglalás kap („dilemmára vár”).
**Bizonyíték (bejárás, 2026-12-05):** Dilemmák (8 nyitott) → Rögzítési lista; `RecordingList.tsx:415–435` (csak a
`released` sor).
**Érintett követelmény:** 5.10, 9.3
**Javaslat:** az „Állás” dobozban egy sor: „8 igény még dilemmára vár, nincs a listán · Dilemmák →”.
**Döntés / állapot:** javítva (28159e0, 2026-12-05). Az „Állás” dobozban (üres listánál a kártyán) sor: „3 igény még dilemmára vár: 1 nincs a listán, 2 tétel helye döntés után változhat · Dilemmák →”. Ellenőrizve a böngészős előnézetben. Közben talált rokon hiba: HJ-070.

### HJ-068 · S3 · felület/Figyelmeztetések (számlálók, „Nincs:” sor) · javítva
**Mi a hiba:** (1) A figyelmeztetések száma három helyen háromféle. Az oldalsáv jelvénye 5, a Tervezet és a Rögzítési lista
8, az oldalon 5 általános és 3 limit-közelítés. (2) Az oldal alján ez áll: „Nincs: … zivatarveszély, hiányzó adat.”,
miközben fölötte öt „hiányzó adat” címkés általános figyelmeztetés van („Nincs megadva ráérés a hétre”).
**Bizonyíték (bejárás, 2026-12-05):** a számlálók: `src/renderer/src/App.tsx:64` (általános + adathiba + megdőlt döntés),
`DraftView.tsx:265` és `RecordingList.tsx:169` (foglaláshoz kötött + általános). A „Nincs:” sor csak a foglaláshoz
kötött csoportokat nézi (`WarningsScreen.tsx`).
**Érintett követelmény:** 10. fejezet (Figyelmeztetések)
**Javaslat:** egyetlen közös számláló legyen, és az oldal tételeit számolja (általános, foglaláshoz kötött, adathiba,
megdőlt döntés). A „Nincs:” sor a hiányzó adatnál az általános tételeket is vegye figyelembe, vagy a hiányzó adatos
általános tételek kerüljenek a „Hiányzó adat” csoportba.
**Döntés / állapot:** javítva (f4afa38, 2026-12-05). Egyetlen számláló (`warningTotal`, teszttel) az oldalsávon, a Tervezeten, a Rögzítési listán és a Figyelmeztetések fejlécében: általános + foglaláshoz kötött + adathiba + megdőlt döntés. A „Nincs:” sor nem sorolja fel azt a csoportot, amely az általánosak közt szerepel. Ellenőrizve a böngészős előnézetben.

### HJ-069 · S3 · súgó (Beállítások fülei, import-útmutató) · javítva
**Mi a hiba:**
(1) A súgó „A tíz fül áttekintése” címet viseli, a táblázatában 11 sor van, a Beállításokban 12 fül. A
„FlightLogger-import” fül hiányzik a táblázatból.
(2) A Beállítások → FlightLogger-import útmutatója szerint „a tétel »FlightLoggerbe« gombja egy foglalást” másol. Ilyen
gomb a Rögzítési listán nincs, csak a „Mind a FlightLoggerbe”.
(3) Adatforrás fül: „Alaphelyzetbe állítás (Reset)”. Az angol „Reset” nem FlightLogger-kifejezés, ezért fölösleges.
**Bizonyíték (bejárás, 2026-12-05):** `src/renderer/src/help/helpContent.ts:673–691`; `SettingsScreen.tsx:31` (12 fül);
`src/renderer/src/components/flImportGuide.tsx:147`; Beállítások → Adatforrás.
**Érintett követelmény:** súgó, FLI-03, U-terminológia
**Javaslat:** (1) „A tizenkét fül áttekintése”, a szövegben is, és egy új sor: „FlightLogger-import – automatikus vagy
kézi rögzítés, foglalásszínek, a szkript telepítése”. (2) A mondat legyen: „A Rögzítési lista fejlécében a »Mind a
FlightLoggerbe« gomb az összes még fel nem vitt tételt másolja.” (3) „Alaphelyzetbe állítás”.
**Döntés / állapot:** javítva (22aeccb, 2026-12-05). A súgó „A tizenkét fül áttekintése”, új sor a FlightLogger-import fülnek; az útmutató csak a „Mind a FlightLoggerbe” gombot írja; „Alaphelyzetbe állítás”.

### HJ-070 · S3 · felület/Rögzítési lista (nyitott dilemma ideiglenes helye az importban) · javítva
**Mi a hiba:** a verseny-dilemma ajánlott nyertese ideiglenesen a helyén van, a vesztes a következő legjobb helyén; mindkettő
a rögzítési listán „felviendő” tétel, és a „Mind a FlightLoggerbe” is felviszi, amíg a dilemma nyitott. Ha az oktató
utána másképp dönt, a FlightLoggerben már felvitt foglalást át kell írni vagy le kell mondani. A Tervezet az ideiglenes
helyet halványan jelöli (`tentative`), a rögzítési lista nem.
**Bizonyíték (javítás közben, HJ-067, 2026-12-05):** `openImportEntries` (`src/core/flImport/importBookings.ts:449`) a
`dilemmaId`-s javaslatot is átadja; a vesztest a javaslat nem jelöli, csak a dilemma `requestIds`-e. Bizonyító teszt:
`tests/feltaras/adat-import.test.ts` („HJ-070”).
**Érintett követelmény:** 5.10, 9.3 (a dilemmák a rögzítés előtt dőlnek el)
**Javaslat:** a nyitott dilemmához tartozó igények (a nyertes és a vesztes is) ne kerüljenek az importba; a tételük
„dilemmára vár” állapotú legyen, a Dilemmákra mutató gombbal. Másik lehetőség: maradjanak benne, de a „Mind a
FlightLoggerbe” előtt kérdezzen rá („2 tétel helye még dilemmától függ – kihagyjam?”). Döntés kell.
**Döntés / állapot:** javítva (fd3eeba, 2026-12-05). A felhasználó döntése (2026-12-05): kimaradnak az importból. `awaitingDecision` (core/flImport): a nem standby dilemmák igényei, az ideiglenes (`dilemmaId`) helyűek és a csapatuk; az `openImportEntries` kihagyja őket, a régi foglalásukat nem írja át és nem mondja le. A Rögzítési listán „dilemmára vár” tételek, Dilemmák gombbal. Koncepció: új FLI-19. Ellenőrizve a böngészős előnézetben.

### HJ-071 · S2 · motor/standby és kézi döntés (pipeline `finalEvaluation`, context `reevaluate`) · javítva
**Mi a hiba:** ha az oktató egy repülést maga tesz a helyére (dilemma-válasz, kézi mozgatás a tervezeten vagy „döntse el a
rendszer”), és mellé standby elméletet kér, a repülés javaslatán „Kézi felülbírálás: ütközik a tervezett foglalással
(növendék)” figyelmeztetés jelenik meg. Az ütközést a repülés saját standby elmélete okozza, amely szándékosan a repülés
idejére esik (SZB-15); valódi ütközés nincs.
**Mikor jön elő:** nem a motor döntésével elhelyezett repülés, mellette párosított standby döntés. A motor által
elhelyezett repülésnél csak akkor, ha a végleges ideje a motorpróba-igazítás miatt eltér a kiértékelttől (csak ilyenkor
értékeli újra).
**Bizonyíték:** `tests/core/engine/stages/results.test.ts` – `it.fails('HJ-071: …')` (a 3.5 szakasztesztjei közben került
elő, 2026-12-05). A teljes motorral célzott futtatás: a `plan()` javaslatában a repülésen `hardConstraintOverridden`.
**Gyökérok:** a végleges értékelés (`finalEvaluation`, `src/core/engine/pipeline/helpers.ts:314`) a
`PlanningContext.reevaluate`-et hívja (`src/core/engine/context.ts:694`), amely csak az igény saját, nem standby
elhelyezését veszi ki; a hozzá párosított standby elmélet a kontextusban marad, és a növendék ütközése kizáró feltétel. A
standby saját értékelésénél a párosított repülés felmentést kap (H06, `tryStandby`: `ignoreRefs`), visszafelé nem.
Mellékhatás: ha a döntés ideiglenesen, a saját motorpróbájával állt meg (HJ-008), az `unfirmDecisions` emiatt szükségtelen
szigorú újrafutást kér.
**Érintett követelmény:** SZB-15, H06, 9.5
**Javaslat:** a motorban: a végleges újraértékelés a repüléshez párosított standby elméleteket hagyja figyelmen kívül (a
H06 felmentés tükre). A javítás az `engineLegacy`-be is kell (3.0).
**Döntés / állapot:** javítva (6dd9993, 2026-12-05), a felhasználó kérésére a 4. fázis előtt. A `reevaluate` a repüléshez párosított standby elméleteket nem tekinti ütközésnek (`ignoreRefs`), az `engineLegacy`-ben is. Aranyminta: csak a review.test.ts H06 kézi mozgatásának javaslatáról tűnt el a hamis figyelmeztetés. A hét közbeni figyelést nem érintette: standby csak tervezett (nem FlightLogger-beli) repüléshez párosul.

### HJ-072 · S2 · motor/standby (koncepcióváltozás, SZB-15, a felhasználó döntése) · javítva
**Mi a hiba:** a standby elmélet a felhasználó szándéka szerint önálló elméleti foglalás, amely szándékosan az oktató
egy repülésével esik egybe (jó időben a repülés, rossz időben az elmélet valósul meg), és csak zsúfolt héten kell, amikor
az elmélet vagy a repülés a szabályok szerint nem kap külön helyet. A program ezzel szemben a bizonytalan időjárású napra
eső repülés mellé akkor is standbyt ajánl, ha bőven van hely, és az elméletet megkettőzi: a saját helyén is marad, a
második példánya a repüléshez kötve mozog (a repülés „tartozéka”). A „nincs hely” dilemmában nincs standby lehetőség.
**Mikor jön elő:** minden heti tervben, ahol egy legalább 3 nappal későbbi repülés bizonytalan időjárású napra esik, és
ugyanannak a növendéknek van elméleti igénye; illetve zsúfolt héten, amikor egy elmélet nem kap helyet.
**Bizonyíték:** `tests/core/engine/stages/results.test.ts` – két `it.fails` a „HJ-072” blokkban (szép időben is van
standby-ajánlás; a „nincs hely” dilemmában nincs standby lehetőség).
**Gyökérok:** a korábbi koncepció (SZB-15, 7.4 „Standby elmélet bizonytalan napokra”, a 2026-11-12-i áttekintés Q4
válasza: az elmélet saját helye is megmarad) szerint készült; a felhasználó 2026-12-05-én pontosította a szabályt.
**Érintett követelmény:** SZB-15, SZB-04, 7.4, 9.2 (a koncepcióban 2026-12-05-én átírva); a megvalósítással együtt
frissítendő: KIT-06 („a standby-ajánlást nem számítva”), FLI-19 („A standby-dilemma nem tart vissza”), 9.3 és a súgó
(„Versenyek eldöntése az ajánlás szerint” a standby-dilemmáknál), a fogalomtár többi helye.
**Javaslat:** a motorban: az `offerStandbys` időjárás alapú ajánlása és a `standby` dilemmatípus megszűnik; a „nincs
hely” dilemma (elméletnél és repülésnél is) lehetőségként kínálja a standby elméletet az oktató bármelyik tervezett
repülésének idejére (repülésnél a repülést egy tervezett elmélet idejére), a résztvevők és a terem szabadságával; a döntés
után az elmélet egyetlen helye ez (nincs saját helye mellette), és ugyanúgy jelenik meg, mint bármely elmélet (tervezet,
rögzítési lista, FlightLogger-komment). A meglévő `standby` döntések átvitele (régi tervek) külön átgondolandó. A javítás
az `engineLegacy`-be is kell, amíg az létezik (3.0). A HJ-071 javítása (a repülés mellé szándékosan tett elmélet nem
ütközés) ebben a modellben is érvényes.
**Döntés / állapot:** javítva (2181256, 2026-12-05; a felhasználó döntése: „bármelyik repülés szóba jöhet”, a 4. fázis
előtt). A motor (és az `engineLegacy`) a „nincs hely” és a figyelmeztetéses dilemmában kínálja a standbyt: elméletnél
a legjobb pontú repülés idejét (tervezett, zárolt vagy FlightLoggerben rögzített; a motor által tervezett repülést a
döntés a helyén rögzíti), repülésnél egy motor által tervezett elmélet kezdetét. A döntés (`crowded: true`) után az
elmélet egyetlen javaslata a standby, a repüléssel együtt mozog; ha nem fér el, a döntés megdől, és az elmélet a mohó
körrel újra sorra kerül. A régi (jelölés nélküli) standby döntés döntési hibát ad, az elmélet a saját helyét kapja; a
`noStandby` hatástalan; az automatikus döntés standbyt nem választ. A rögzített standby elmélet a repülésének nem
ütközés (tervezés, hét közbeni figyelés), és a fizetett időbe sem számít. Felület: a tervezeten húzható (máshová téve
önálló helyet kap), a rögzítési listán és az importban rendes tétel. Ezzel a HJ-010 és a HJ-013 is megszűnt. Aranyminta:
196 eltérés (23 eltűnt időjárás-standby dilemma, 61 + 4 új standby lehetőség, 4 kimaradt automatikus standby döntés, a
többi az átírt tesztek és a worlds döntési útjainak új hívása). A koncepció (KIT-06, FLI-19, 9.3, 9.4, 7.4, SZB-15)
frissítve.

### HJ-073 · S4 · felület/Rögzítési lista (renderelés közbeni óra) · javítva
**Mi a hiba:** a „Mind a FlightLoggerbe” gomb felirata és címe (ADT-08: 15 percnél régebbi adatnál „Frissítés, utána
import”) renderelés közben, `Date.now()`-val dönti el, hogy az adat elavult-e. A lista csak akkor rajzolódik újra, ha az
alkalmazás állapota változik (legalább ötpercenként, a tervezés pillanatával), így a 15 perc elteltével legfeljebb kb. 5
percig még a „Mind a FlightLoggerbe (N)” felirat látszik. Kattintáskor a program újra megnézi az időt, és előbb frissít,
tehát elavult adattal nem kerül semmi a vágólapra; csak a felirat késik.
**Mikor jön elő:** a Rögzítési lista nyitva, az adat 15–20 perce frissült, közben semmi nem változik.
**Bizonyíték:** levezetés (`src/renderer/src/screens/RecordingList.tsx`, `dataAgeMs` és `staleForImport`); a React Compiler
lintje (`react-hooks/purity`) a 5.7 bontás óta jelzi. A bontás előtt a nagy komponenst a fordító kihagyta, ezért a lint nem
látta; a kód nem változott. A lint a sorra kivétellel (`eslint-disable-next-line`) hallgat, amíg a javítás nem dől el.
**Érintett követelmény:** ADT-08
**Javaslat:** a képernyő a `useNow(60_000)` órájával számoljon (percenként újrarajzol, renderelés közben nem hív órát), és a
kivétel törlődjön. Viselkedés-változás (felület), külön commit; a felületi háló pillanatképei nem változhatnak, mert a
tesztek ideje rögzített.
**Pontosítás (javításkor):** a késés valójában legfeljebb kb. 1 perc volt, nem 5: az App percenkénti órája (az „Adatok: …”
kijelzés) minden percben az egész felületet, így a listát is újrarajzolta (a React Compiler a buildben nincs bekapcsolva,
semmi nem memoizál). A hiba tehát a renderelés közbeni óra és a szülő órájától való rejtett függés volt; egy memoizált
vagy máshová költöztetett lista ténylegesen késett volna.
**Döntés / állapot:** javítva (6b4ae09, 2026-12-06; a felhasználó döntése: a 6.5 végén). A képernyő saját `useNow()` órával
(percenként) számolja a feliratot, a kattintás a pillanatnyi idővel ellenőriz (modulszintű `ageSinceNow`, mert a React
Compiler a másik helyi függvényt is hívó kezelőben az órát renderelésnek venné); az `eslint-disable` törölve. Teszt:
`tests/ui/rogzitesAdatkor.test.tsx` (14,5 percnél friss, 16,5 percnél „Frissítés, utána import”; egy ötperces órával piros).

### HJ-074 · S2 · adatfrissítés (saját repülések hibája, main/data/refresh) · javítva
**Mi a hiba:** ha a frissítésben a saját repülések letöltése hibát ad, a hibalistában megjelenik egy „Repülések: …” sor,
de a motor úgy tervez, mintha az oktató az elmúlt egy évben nem repült volna. A 28 napos, éves és 12 hónapos limitek
(LIM-01) csak a kézi korrekciókat és a jövőbeli foglalásokat látják, a múltbeli foglalások repült idejét a motor szándékosan
nem számolja (azt a repülésekből veszi, HJ-040). A tervezet így limitet sértő repülést javasolhat figyelmeztetés nélkül.
Az előzmény-gyorsítótárban közben ott van a legutóbbi sikeres letöltés: a frissítés csak a gyorsítótár mentésénél pótol
vele („a hibás részt a korábbi érték pótolja”), a csomagnál nem. A hiányos csomag a heti gyorsítótárba is bekerül, és a
következő indításkor ez jelenik meg először.
**Mikor jön elő:** a „Saját repülések (limitek)” rész hibája (5xx a próbálkozások után, 429, GraphQL-hiba), miközben a
gépek és a foglalások lejönnek; a limit közelében járó oktatónál számít.
**Bizonyíték:** `tests/feltaras/fofolyamat-csendes.test.ts` – `it.fails('HJ-074: …')`: az első frissítés után a gyorsítótárban
1 repülés van, a második (hibás) frissítés csomagjában 0. A frissítési háló „hibás rész a második frissítésnél” forgatókönyve
ugyanezt rögzíti.
**Gyökérok:** `src/main/data/refresh.ts:473–476` (hibánál `instructorFlights = []`), `:478–485` (a korábbi érték csak a
gyorsítótárba kerül), `src/main/ipc.ts:209–212` (a részleges csomag is a heti gyorsítótárba megy),
`src/core/engine/context/limits.ts:108–131` (a múlt repült ideje csak a repülésekből).
**Érintett követelmény:** LIM-01, LIM-02, LIM-06, ADT-05
**Javaslat:** a főfolyamatban (`refresh.ts`): hibánál a gyorsítótár repülései pótoljanak (a hibaszövegben a letöltés
idejével: „a legutóbbi, … -i adattal számol”); gyorsítótár nélkül a rész hibája legyen végzetes, mint a foglalásoké
(HJ-003), vagy kapjon a pillanatkép „hiányos repült idő” jelzést, amelyre a motor minden repülésnél figyelmeztet. A
`tests/main/data/refresh.test.ts` „a többi rész hibája nem végzetes” elvárása ennek megfelelően változik.
**Döntés / állapot:** javítva (e7b0080, 2026-12-05; a felhasználó döntése: a 6.5 ezzel a kettővel kezdődik, a korábbi adat pótoljon, jelezve). Hibánál az előzmény-gyorsítótár legutóbbi sikeres letöltése számít (a repülések a letöltéssel azonos egyéves ablakra szűrve), a hibasor kiegészül: „– a tervezés a legutóbbi sikeres letöltés (ÉÉÉÉ-HH-NN óó:pp) adatával számol.”; ha nincs ilyen, a frissítés meghiúsul, mint a foglalásoknál (HJ-003), és a korábbi adat marad. A sikeres részek ilyenkor is a gyorsítótárba kerülnek; a pótolt adat nem kerül vissza frissként. Koncepció: ADT-05 pontosítva.

### HJ-075 · S2 · adatfrissítés (haladás hibája, main/data/refresh) · javítva
**Mi a hiba:** ha a növendékek haladásának letöltése hibát ad, a hibalistában megjelenik egy „Haladás: …” sor, de a
csomagban a növendéknek egyetlen elkönyvelt feladata sincs. Az automatikus feladatválasztás (7.5, SZB-02) ezért minden
automatikus igénynek a feladatsor elejét adja: a tervezet, a rögzítési lista és a FlightLogger-import is rossz feladattal
megy, és a „Van még hely?” lista is az első feladatokat kínálja. A „régen repült növendék” figyelmeztetés is eltűnik (a
növendék utolsó repülése ismeretlen), és a növendékek repült idejét a limitek csak a foglalásokból becsülik. Az
előzmény-gyorsítótárban közben ott van a legutóbbi sikeres letöltés, de a csomag nem használja (mint a HJ-074-nél), és a
hiányos csomag a heti gyorsítótárba is bekerül.
**Mikor jön elő:** a „Növendékek haladása” rész hibája, legalább egy hozzárendelt növendékkel.
**Bizonyíték:** `tests/feltaras/fofolyamat-csendes.test.ts` – `it.fails('HJ-075: …')`: a második (hibás) frissítés csomagjában
0 elkönyvelés van, és a haladásban nincs utolsó feladat, pedig a gyorsítótárban ott vannak.
**Gyökérok:** `src/main/data/refresh.ts:449–460` (hibánál `records = {}`, `lastFlightAt = {}`, `studentFlights` nincs),
`:466–469` (a haladás az üres elkönyvelésekből), `src/renderer/src/planInput.ts:44–57` (`assignAutomaticLectures` ebből
oszt feladatot), `src/core/engine/pipeline/stages/warnings.ts:16` (ismeretlen utolsó repülésnél nincs figyelmeztetés).
**Érintett követelmény:** ADT-04, SZB-02, 7.5, TRV-19, LIM-03
**Javaslat:** a főfolyamatban, a HJ-074-gyel azonos módon: hibánál a gyorsítótár elkönyvelései pótoljanak (jelezve);
gyorsítótár nélkül végzetes hiba, vagy „ismeretlen haladás” jelzés, amelynél az automatikus feladatválasztás nem ad
feladatot (az igény feladat nélkül marad, és ezt jelzi). A két hiba egy javításban is kezelhető.
**Döntés / állapot:** javítva (e7b0080, 2026-12-05; a felhasználó döntése: a 6.5 ezzel a kettővel kezdődik, a korábbi adat pótoljon, jelezve). Hibánál az előzmény-gyorsítótár legutóbbi sikeres letöltése számít (csak ha minden hozzárendelt növendéket lefed), a hibasor kiegészül: „– a tervezés a legutóbbi sikeres letöltés (ÉÉÉÉ-HH-NN óó:pp) adatával számol.”; ha nincs ilyen (vagy egy új növendék adata hiányzik belőle), a frissítés meghiúsul, mint a foglalásoknál (HJ-003), és a korábbi adat marad. A sikeres részek ilyenkor is a gyorsítótárba kerülnek; a pótolt adat nem kerül vissza frissként. Koncepció: ADT-04 pontosítva.

### HJ-076 · S2 · adatfrissítés (ráérések hibája, main/data/refresh) · javítva
**Mi a hiba:** ha egy személy ráérésének letöltése hibát ad, a motor őt a héten mindig szabadnak veszi. Az oktatónál ez
nyom nélkül marad: a motor a „nem elérhető” időszakába is tervez, és „Ráérésen kívül” figyelmeztetést sem ad. A
növendéknél a figyelmeztetés „Nincs megadva ráérés a hétre” – mintha a növendék nem adott volna meg semmit, pedig csak a
letöltés hiúsult meg. A hibalistába csak az első hibás ráérés kerül, és a szövegből nem derül ki, kié.
**Mikor jön elő:** a „Ráérések” részek bármelyikének hibája; ha több is hibás, csak egy látszik.
**Bizonyíték:** `tests/feltaras/fofolyamat-csendes.test.ts` – `it.fails('HJ-076: …')`: az oktató és a növendék ráérése is
hibás, a hibalistában egyetlen „Ráérések: A FlightLogger hibát adott …” sor van, név nélkül. A motor viselkedése
levezetés: `src/core/engine/context/evaluate.ts:386` (hiányzó ráérés → nincs eltérés), `:252–255` (az oktatót is így
nézi), `src/core/engine/pipeline/stages/warnings.ts:29–33` (csak a tervezett növendékekre, „nincs megadva” szöveggel).
**Gyökérok:** `src/main/data/refresh.ts:430–435` (`availabilityError ??=`: csak az első hiba, a személy nélkül; a hibás
személy kulcsa kimarad a `availabilities`-ből, ami a „nincs megadva” esettel azonos).
**Érintett követelmény:** ADT-02, SZB-03
**Javaslat:** a főfolyamatban: minden hibás ráérés kerüljön a hibalistába, a személy nevével; a pillanatkép jelölje a le
nem jött ráéréseket, és a motor figyelmeztetése erre külön szöveget adjon („A ráérése nem jött le: a motor szabadnak
veszi”), az oktatóra is. Az oktató saját ráérésének hibája lehetne végzetes is (a felhasználó dönt).
**Döntés / állapot:** javítva (d292732, 2026-12-05; a felhasználó döntése: a 6.5-ben a HJ-074/075 után). Minden hibás ráérés külön sort kap a személy nevével; a pillanatkép `availabilityFailed` mezője jelöli őket; a motor figyelmeztetése („A ráérése nem jött le a FlightLoggerből, ezért a motor szabadnak veszi: frissítsd újra az adatokat.”) a meg nem adottól külön, az oktatóra is (ha van igény). A motor továbbra is szabadnak veszi őket; az oktató saját ráérésének hibája nem végzetes (ez a javaslat nyitott változata, a felhasználó kérheti). Koncepció: SZB-03 pontosítva.

### HJ-077 · S4 · időjárás-pontosság (a mérés tárolója, main/skillStore) · javítva
**Mi a hiba:** a modellpontosság mérése (ADT-07) hetek alatt gyűlik, és nem gyorsítótár. Ha a fájlja megvan, de épp nem
olvasható (jogosultság, zárolás, átmeneti lemezhiba), a tároló ezt a hiányzó fájllal azonos módon kezeli: a következő
frissítés üres mérésből indul, és a mentés felülírja a felgyűlt mérést. A tervezés időjárás-súlyai az induló értékekre
állnak vissza, és erről sehol nincs jelzés. A tároló leírása szerint csak a sérült vagy ismeretlen formátumú fájlnál
indul elölről a mérés; a beállítások, a tervek és a kulcs tárolója is csak a hiányzó fájlt (ENOENT) nyeli el.
**Mikor jön elő:** ritkán: a mérés fájlja létezik, de az olvasása nem ENOENT hibával hiúsul meg, a mentése viszont sikerül.
**Bizonyíték:** `tests/feltaras/fofolyamat-csendes.test.ts` – `it.fails('HJ-077: …')` (olvashatatlan fájl, utána a mentés
üres méréssel írja felül); rootként és Windowson kimarad, mert ott a jogosultság nem tiltja az olvasást.
**Gyökérok:** `src/main/skillStore.ts:64–68` (minden olvasási hiba → `undefined`), `src/main/data/modelSkill.ts:92`
(`load().catch(() => undefined) ?? üres`, utána mentés).
**Érintett követelmény:** ADT-07
**Javaslat:** a tároló csak az ENOENT-et nyelje el (mint a `configStore`/`planStore`); a többi olvasási hiba kerüljön a
mérés hibái közé („Időjárás – modellpontosság: …”), és ilyenkor a frissítés ne mentsen.
**Döntés / állapot:** javítva (50808f6, 2026-12-05; a felhasználó döntése: a 6.5-ben a HJ-076 után). A tároló csak az ENOENT-et veszi üres mérésnek (a sérült fájl szándékosan továbbra is elölről indít); a többi olvasási hibánál az `updateModelSkill` nem kér METAR-t és nem ment, az induló súlyokkal számol, és „Időjárás – modellpontosság: A korábbi mérés nem olvasható …” hibát ad.

### HJ-078 · S4 · felület/Van még hely? (le nem jött ráérés) · javítva
**Mi a hiba:** ha egy növendék ráérése nem jött le a FlightLoggerből, a „Van még hely?” ablak úgy írja ki, mintha meg sem
adta volna: „· nincs megadott ráérés”, illetve „Nincs megadott ráérése a hétre: a motor szabadnak veszi, ezért a hely csak
feltételes.” A figyelmeztetések és a Heti igények képernyő közben (HJ-076 óta) helyesen azt mondják, hogy a ráérés nem jött
le, és újra kell frissíteni. Az oktató két ellentmondó jelzést lát, és a növendéktől kérheti a már megadott ráérést.
**Mikor jön elő:** a frissítésben egy növendék `UserAvailabilities` lekérdezése hibás (a pillanatkép
`availabilityFailed` listájában van), és az oktató megnyitja a „Van még hely?” ablakot.
**Bizonyíték:** levezetés. `src/core/engine/openings.ts:231` a `missingAvailability` jelzőt csak az üres ráérésből számolja
(`availabilityFailed`-et nem néz); `src/renderer/src/components/openings.tsx:168` és `:268` erre a „nincs megadott”
szöveget írja. A HJ-076 javítása a `missingAvailabilityNote()`-ot csak a motor figyelmeztetéseibe és a Heti igényekbe kötötte be.
A 7.0 kódátnézése (`/code-review high`, `refaktor-alap..dev`) találta.
**Érintett követelmény:** SZB-03, KIT-07
**Javaslat:** a helykeresés eredménye külön jelezze a le nem jött ráérést (vagy a felület a pillanatkép `availabilityFailed`
listáját nézze), és a szöveg a `missingAvailabilityNote()`-ból jöjjön. A sorrend (a ráérés nélküliek a végén) maradhat.
Viselkedés-változás (felület), külön commit.
**Döntés / állapot:** javítva (4268961, 2026-12-06; a felhasználó döntése: a 7.2-ben, a HJ-079 után). A „Van még hely?” ablak a pillanatkép `availabilityFailed` listáját nézi: a választóban „a ráérése nem jött le”, a magyarázatban az újbóli frissítés a teendő; a ténylegesen megadatlan ráérés szövege nem változott. Bizonyíték: `tests/ui/helykeresesRaeres.test.tsx` (a javítás előtt piros).

### HJ-079 · S3 · tervezet tárolása (gyors hétváltás, main/planStoreCore, state/useDataLoader) · javítva
**Mi a hiba:** ha az oktató egy hét tervezetét módosítja, majd nagyon gyorsan másik hétre és vissza vált, a visszaváltáskor
betöltött tervezet a módosítás előtti lehet. A felület ezt mutatja, és a következő mentés felülírja vele a lemezen az újabbat:
a módosítás nyom nélkül elveszik.
**Mikor jön elő:** A hét módosítása függő mentéssel → váltás B-re (a `loadWeek` kiírja a függő mentést, de nem várja meg:
`void savesRef.current?.flush()`, `src/renderer/src/state/useDataLoader.ts:142`) → visszaváltás A-ra, mielőtt a mentés a
lemezre ért. A főfolyamat tárolója (`src/main/planStoreCore.ts`) ugyanarra a fájlra a mentést (ideiglenes fájl, majd átnevezés)
és a betöltést nem sorolja egymás után, így a betöltés a régi fájlt olvassa. Ritka: a visszaváltásnak a fájlírás ideje
alatt kell történnie (lassú lemez, felhőszinkronos mappa).
**Bizonyíték:** `tests/feltaras/zaras-atnezes.test.ts` – a még íródó mentés után indított betöltés a régi tervezetet adja
(`it.fails`; az előfeltétel: megvárt mentés után az újat). A 7.0 kódátnézése találta.
**Érintett követelmény:** 4. fejezet (Tervezet – helyben tárolt), HJ-029
**Javaslat:** a tárolóban (`planStoreCore`) hetenként egymás után futó mentés és betöltés (egy ígéretlánc a fájlútra), így
minden hívót véd; a felületen a `loadWeek` a hét betöltése előtt várhatja meg a `flush`-t is. Viselkedés-változás, külön commit.
**Döntés / állapot:** javítva (2628166, 2026-12-06; a felhasználó döntése: a 7.2-ben, a HJ-078 előtt). A tároló hetenként a hívás sorrendjében, egymás után futtatja a mentést és a betöltést; a felületen nem kellett változtatni, mert az IPC-kezelők az üzenetek sorrendjében, `await` nélkül hívják a tárolót. Egy művelet hibája csak a saját hívójához jut.

### HJ-080 · S2 · motor/csapatok (feladatsorrend, pipeline/stages/teamPlacement) · javítva
**Mi a hiba:** ha két növendék egymás utáni automatikus feladatú órái közös briefinges csapatokban vannak, a motor a
csapatokat az azonosítójuk szerint helyezi el, nem a feladatsor szerint. A sorban későbbi óra csapata így előbb kerülhet sorra,
és elviheti a hét legjobb helyét (például a hétfőt); a korábbi óra csapatának utána csak előtte lehetne helye, ezért dilemmába
kerül, pedig a héten mindkettő elférne sorrendben.
**Mikor jön elő:** legalább két csapat, amelyeknek a tagjai ugyanannak a feladatsornak (ELS-05) egymás utáni elemei, és a
későbbi óra csapatának az azonosítója a rendezésben előrébb van. A csapat-azonosító véletlenszerű, így a hétről hétre más.
**Bizonyíték:** `tests/feltaras/csapat-sorrend.test.ts` – `it.fails('HJ-080: …')`: hétfőn rossz idő (a szimulátornak ez a
legjobb), a 2. óra csapata hétfőre kerül, az 1. óráé sehová. Gyökérok: `placeTeamsOf`
(`src/core/engine/pipeline/stages/teamPlacement.ts`), a `teamOrder` a taglétszám, aztán `a.id.localeCompare(b.id)` szerint
rendez; a sorrend kényszere (`order`, `context/evaluate.ts`) csak a már elhelyezett társfeladatot nézi.
**Érintett követelmény:** ELS-05, KBR-07
**Javaslat:** a motorban (`placeTeamsOf`) a csapatok sorrendje kövesse a tagok feladatsorát: az a csapat jöjjön előbb,
amelynek a tagja egy másik csapat tagjánál korábbi a sorban (topologikus sorrend, egyenlőségnél a mostani rendezés).
Viselkedés-változás, külön commit, aranyminta-eltérések indoklásával.
**Döntés / állapot:** javítva (2026-12-07; a felhasználó valódi hetéből: két növendék IV/1.S–5.S szimulátoros
csapatórái hétfőn–kedden nem kaptak helyet, az 5. csapat kimaradt). A `placeTeamsOf` a csapatokat az
`orderTeamsBySequence` szerint veszi sorra: a sorban korábbi óra csapata előbb; egyébként és körnél a régi sorrend.
Terv: `docs/csapat-elosztas-terv.md`.

### HJ-081 · S2 · motor/csapatok (előrelátás nélküli elhelyezés, pipeline/stages/teamPlacement) · javítva
**Mi a hiba:** a sorban első óra csapata a hét legjobb pontú helyére kerül, akkor is, ha az a hét vége felé van; a sorban
következő óráknak (amelyek csak utána jöhetnek) így nem marad hely, és „nem fér be együtt” dilemmát kapnak, miközben a hét
eleje üres marad. A rossz idő illesztése (szimulátornál a rossz idejű nap előnyös) és az oktató napi terhelése (az üres nap
előnyös) ezt felerősíti: a korai, de már foglalt napok kevesebb pontot kapnak. A dilemma indoklása is félrevezető: „nem fér a
munkaidőbe, vagy valamelyik tag minden időpontban akadályba ütközik” – a valódi akadályt, a feladatsorrendet nem nevezi meg.
**Mikor jön elő:** egy növendék (vagy csapat) több egymás utáni automatikus feladatú órája ugyanazon a héten, kevés szabad hely
(naponta legfeljebb egy csapat fér be), és a hét legjobb pontú helye nem a hét elején van.
**Bizonyíték:** `tests/feltaras/csapat-sorrend.test.ts` – `it.fails('HJ-081: …')`: három csapat (1–3. óra), naponta egy fér,
pénteken rossz idő; az 1. óra csapata péntek 8:00-ra kerül, a 2. és 3. dilemmába. Sorrend nélkül (ugyanaz a hét) mind a három
elfér. A csapatoknak nincs helyi javítása és ismétlő köre (`tiers.ts`: a `repairLocally` és a `retryUnplaced` a csapattagokat
kihagyja).
**Érintett követelmény:** ELS-05, KBR-07, 7.1 (helyi javítás)
**Javaslat:** a motorban, a HJ-080 után. Lehetőségek: (a) a sorban korábbi csapat jelöltjei közül csak az jöhet szóba, amely
után a sor hátralévő csapatainak még marad sorrendben hely (előrenézés a sor hosszáig); vagy (b) helyi javítás a csapatokra:
ha egy csapat a sorrend miatt nem fér be, a sorban előtte lévő csapatot korábbi helyre próbálja áttenni. A dilemma szövege
nevezze meg a feladatsorrendet, ha az az akadály (mint a „nincs hely” dilemma `order` akadálya). Viselkedés-változás, külön
commit.
**Döntés / állapot:** javítva (2026-12-07, a felhasználó döntése: a HJ-080 után, a növendék napi elosztásával együtt;
terv: `docs/csapat-elosztas-terv.md`). Ha egy csapatnak vannak sorbeli utódai, a `placeLookingAhead` a jelöltjeit
rangsor szerint próbálja, mindegyik után az utódokat is mohón; az első teljes próba nyer. A sikertelen próba végénél nem
korábban végződő jelöltek kimaradnak, legfeljebb 10 próba; ha egyik sem teljes, a legtöbb utódot elhelyező próba helye
marad. A csapat-dilemma szövege megnevezi a feladatsorrendet, ha a tag sorbeli szomszédja már a tervben van.
Kiegészítés (2026-12-07, a felhasználó döntése): az előrenézés előtt a `placeChainSpread` keres a sorba kötött
csapatórákra (a csapat és az utódai) úgy, hogy mind tisztán elférjenek a lehető legkevesebb dupla nappal (a növendék napi
elosztása; dupla nap nélkül, aztán legfeljebb egy, kettő …). Szintenként napokra csoportosít (a napon belül a rangsor első
tiszta helye, legfeljebb 3 próba), a lépésszám korlátos (60 jelöltlista). Csak nem 0 súlynál fut; ha a korláton belül nincs
megoldás, a `placeLookingAhead` jön. A hiba-hét mintáján (öt óra, négy használható nap) hétfő, szerda, csütörtök, péntek,
péntek lesz (súly nélkül hétfő, hétfő, szerda, péntek, péntek).

### HJ-083 · S3 · felület/Dilemmák (csapat-dilemma, kézi időpont) · javítva
**Mi a hiba:** a közös briefing csapat dilemmájánál (KBR-07) nincs időpont-térkép: az oktató csak a felkínált
lehetőségek (figyelmeztetéssel együtt, ezen a héten egyénileg, halasztás) közül választhat, a csapat közös kezdését kézzel
nem állíthatja be. A többi dilemmán van térkép; a csapatnál a felület szándékosan kihagyta, mert az egy tagra szóló térkép
döntését a motor csapattagra nem alkalmazza.
**Mikor jön elő:** minden csapat-dilemmánál (a felhasználó jelezte, 2026-12-08).
**Bizonyíték:** `tests/core/engine/explore.test.ts` – „csapat-dilemma: időpont kézzel a térképen”: a térkép a tagot egyedül,
a saját briefingjével értékelte; a felületen (`DilemmaWizard.tsx`, `pickable`) a csapatnál üres volt a térkép.
**Érintett követelmény:** KBR-07
**Döntés / állapot:** javítva (2026-12-08). A `createSlotExplorer` csapat-dilemma módja (`options.team`) a csapat közös
kezdését értékeli a motor elrendezésével (`layoutTeam`), a tagokat együtt (a limitben a társak is); a választott gép a
„fő gép”, amelyre minden tag kerül, aki repülhet vele. A választás a csapat minden tagjára csapatdöntést hoz
(`candidateDecisions`), ezt a motor a meglévő csapatdöntésként alkalmazza. A felületen a csapat-dilemmán „A csapat
közös kezdése a térképen”, a részletekben a tagok repülése és gépe. Koncepció KBR-07, súgó frissítve.

### HJ-084 · S2 · adat/Haladás (más oktatóval repült feladatok) · javítva
**Mi a hiba:** a haladás csak a kulcs tulajdonosa által oktatott feladatokat tartalmazta. A más oktatóval repült feladat
nem számított teljesítettnek, ezért rossz lehetett a soron következő feladat, az utolsó repülés (kihagyás) és a növendéki
limitek múltbeli repült ideje. A FlightLogger `trainings` lekérdezése az oktatói kulccsal ennyit ad (2026-11-12).
**Mikor jön elő:** minden növendéknél, aki más oktatóval is repül. Az élő próbán (2026-12-13, `npm run lekeres -- haladas`)
egy növendék 28 elkönyvelt feladatából a program 1-et látott.
**Bizonyíték:** `tests/main/data/refresh.test.ts` – „a más oktatóval repült feladatok (HJ-084)”.
**Érintett követelmény:** ADT-04, SZB-02, NOV-08, LIM-03
**Döntés / állapot:** javítva (2026-12-13). A feladatok a növendék programjai felől is lejönnek (`user` → `userPrograms` →
`trainings`, `src/main/data/refresh/progress.ts`), növendékenként és programonként lapozva, a régi lekérdezés mellett. A
régi, hiányos előzmény-gyorsítótárnál egyszer teljes letöltés (`allInstructors` jelölő), utána csak a változások. Hibánál
a HJ-075 szabálya érvényes.

### HJ-085 · S4 · adat/Előzmény-gyorsítótár (korábbi foglalások) · javítva
**Mi a hiba:** a lemezen tárolt előzmények sémája (`historySchema`, `src/main/dataCache.ts`) nem ismeri a korábbi
foglalások `userIds` mezőjét (HJ-026), ezért a betöltés eldobja. A frissítés így a gyorsítótárat sosem tekinti
használhatónak, és az elmúlt 28 nap foglalásait minden alkalommal teljesen letölti. Rossz adatot nem okoz, csak fölösleges
kéréseket (lassabb frissítés, közelebb a kéréskorlát).
**Mikor jön elő:** minden teljes frissítésnél.
**Bizonyíték:** `tests/feltaras/elozmeny-gyorsitotar.test.ts`.
**Érintett követelmény:** LIM-03 (H09)
**Javaslat:** a séma `pastBookings` részébe a `userIds` (nem kötelező) mező.
**Döntés / állapot:** javítva (2026-12-13). A séma megtartja a `userIds` mezőt. Mivel a gyorsítótár ettől kezdve tényleg él,
a letöltéskor még jövőbeli napok (a hét előtti szakasz) továbbra is teljesen jönnek le: a véglegesen törölt, nem lemondott
foglalást a változáslekérdezés nem jelzi. Teszt: `tests/main/data/pastBookings.test.ts` (iskolaméretű szintetikus szerver).

### HJ-086 · S2 · adatfrissítés (fölösleges FlightLogger-kérések) · javítva
**Mi a hiba:** minden frissítés mindent újra lekért, bármi indította: hétváltás, óránkénti és háttérfrissítés, importcsomag
utáni visszatérés. Iskolaméretű szintetikus szerveren (454 növendék, napi 60 foglalás, 9 hozzárendelt növendék) egy
frissítés 52–59 kérés volt. A program emiatt rendszeresen elérte a kéréskorlátot, és a FlightLogger is jelezte a túl sok
lekérdezést.
**Mikor jön elő:** minden frissítésnél; a legtöbb kérés import közben, mert ott minden visszatérés teljes frissítést indít.
**Bizonyíték:** `tests/main/data/requestSaving.test.ts` (kérésszám, és hogy az adat azonos a teljes letöltésével).
**Érintett követelmény:** ADT-10 (új), FLI-08, ADT-06
**Döntés / állapot:** javítva (2026-12-13, a felhasználó kérésére: ami hátrány nélkül elhagyható, az rögtön). Kérésszámok
előtte → utána: első indítás 59 → 41, a háttérben figyelt hét utána 52 → 8, óránkénti kör (két hét) 104 → 15, importból
visszatérve 52 → 2, visszaváltás 10 percen belül 52 → 0, Frissítés gomb 52 → 18.
- A ráérések és a haladás változása tíz személyre egy kérésben (`AvailabilityBatch`, `ProgressChanges`); a feladatok csak
  annál töltődnek le, akinél változott. Ha a szerver a közös kérést elutasítja, egyenként, mint eddig.
- Három frissítési mód (`RefreshMode`): `manual`, `auto`, `bookings`; a megőrzött részek szabálya a `refresh/session.ts`.
- Csak a használt mezők (`Fleet` az `Aircraft` helyett) és nagyobb lapok, az 5000 pontos korlát alatt
  (`tests/fixtures/queryComplexity.ts`); ha a szerver a nagyobb lapot nem fogadja el, 100-zal próbálkozik.
- Melléktermék: a már nem hozzárendelt növendék haladása nem marad a gyorsítótárban (a változásai nem jöttek volna le), és a
  névjegyzék 12 óránkénti teljes letöltése rendszeres frissítés mellett is megtörténik.
**Nem bizonyított:** élesben a 100-nál nagyobb lap és a közös kérés; ha nem működnek, a tartalék út lép be.

### HJ-087 · S2 · motor/elhelyezés (átrendezés a kettős foglalás előtt, pipeline/stages/makeRoom) · javítva
**Mi a hiba:** a terv üresen hagyott jó helyeket, miközben egy igényt kettős foglalással vagy „nincs hely” dilemmával adott
az oktatónak. Egy másik, szabadon mozgatható repülés áttételével mindkettőnek lett volna tiszta helye.
**Mikor jön elő:** zsúfolt héten, ha két igény közül csak az egyiknek van több lehetősége, és a mohó kör azt teszi le előbb,
épp a másik egyetlen helyére. A `warn:` dilemma cserét sem ajánlott.
**Bizonyíték:** `tests/core/engine/rearrange.test.ts`. Két repülés egy délutánra: `a` két időpontban is mehetne, `b` csak
egyben; `a` foglalta el, `b` kettős foglalást kapott.
**Gyökérok:** az elhelyezés nem lépett vissza. A `noCleanSlot` azonnal dilemmát nyit; a `repairLocally` csak jobb pontért
mozgat, helycsinálásért nem; a `retryUnplaced` csak a már szabad helyeket nézi.
**Érintett követelmény:** SZB-04, 7.1, 9.1, ELS-02, TRV-02
**Döntés / állapot:** javítva (7489440, 2026-12-15). A felhasználó döntése: a motor magától átrendezhet. A réteg végén új lépés
(`makeRoom`) legfeljebb két, a motor által elhelyezett, azonos elsőbbségű igényt tesz át másik tiszta helyre. A döntéssel
elhelyezett, a rögzített, a kiküldött, a fix időpontú, a csapattag és a dilemma ajánlásaként álló igény a helyén marad.
**Mérés (szintetikus hetek, régi → új):** 300 zsúfolt héten az elakadt igény 823 → 769, a kettős foglalásos dilemma
206 → 183; a verseny-dilemmák változatlanok (428). 1050 héten nem volt olyan hét, ahol több igény maradt volna elakadva; aki
kiszorult, fontosabb igénynek adta át a helyét. Egy zsúfolt hét tervezése átlagosan kb. 30%-kal tart
tovább (egy-két tized másodperc), a többi hété alig változott; a próbák száma rétegenként korlátos.
A legrosszabb mért eset (20 igény, 13 elakadt) 2,2-szeres idő.
**Elvetett változatok:** más feldolgozási sorrend (a korlátokkal szinte nem segít); többlépéses lánc (alig jobb,
háromszoros legrosszabb futásidő); előszűrés a kitettek többi helye szerint (nem látja a frissen
nyíló réseket).
**Korlát:** a kettős foglalásos dilemmák többsége megmarad. Hosszú próbálgatással a szintetikus heteken további részük is
megoldható lenne, de csak a korlátok feladásával (verseny-dilemmák újraosztása) vagy a programban vállalhatatlan futásidővel.

### HJ-088 · S3 · felület/Dilemmák (miért nem jók az üresnek látszó időpontok) · javítva
**Mi a hiba:** a „Csak figyelmeztetéssel” dilemma nem mondta meg, miért nem jók azok az időpontok, amelyek a tervezeten
üresnek látszanak. Az oktató így azt hihette, hogy a program jó helyeket hagy ki. Az ok csak a térkép celláinak súgójában
látszott, egyenként.
**Mikor jön elő:** minden figyelmeztetéses dilemmánál. A tervezeten csak az oktató foglalásai látszanak, a gépé, a
növendéké és a limitek nem.
**Bizonyíték:** `tests/core/engine/freeTimes.test.ts`, `tests/ui/dilemmaUresIdok.test.tsx`
**Érintett követelmény:** 9.2, TRV-16
**Döntés / állapot:** javítva (2026-12-15). A figyelmeztetéses és a „nincs hely” kártya térképe fölött okonként, naponként
összevonva látszanak az oktató szabad idejébe eső kezdések (`explainFreeTimes`). A térkép jelöltjeiből, a végleges terv mellett
számol; a terv és a futásideje nem változik.

## Elvarratlan szálak – kiinduló lista (2026-12-01)

A `bash .claude/skills/fb-szalak/kovetes.sh --csak-hianyos` szerint ezekre az MVP-követelményekre a kód (`src/`,
`tools/`) nem hivatkozik, és egy részükre teszt sem. Lehet, hogy meg vannak valósítva, csak az azonosító hiányzik
mellőlük; ezt a `/fb-szalak` döntötte el tételenként (2026-12-02); a valódi hiányok HJ-bejegyzést kaptak.

| Azonosító | Röviden | Teszt hivatkozik? | Besorolás |
|---|---|---|---|
| ADT-08 | Rögzítés előtt összeveti a tervet a FlightLogger friss állapotával | nem | részben megvan → HJ-050 |
| ALP-01 | Különálló, helyben futó alkalmazás | nem | megvan, jelöletlen → HJ-054 |
| ALP-04 | A foglalásokat az oktató rögzíti | nem | megvan, jelöletlen → HJ-054 |
| FLI-06 | „Foglalás megkezdése”: a szkript a FlightLogger saját ablakát tölti ki | nem | megvan (szkript), jelöletlen → HJ-054 |
| FLI-07 | Amit a szkript nem tud egyértelműen kitölteni, azt mentés előtt jelzi | nem | megvan (szkript), jelöletlen → HJ-054 |
| FLI-10 | A csomag és a lista csak a vágólapon és a böngésző helyi tárában | nem | megvan (szkript), jelöletlen → HJ-054 |
| FLI-13 | Az igény űrlapján a tervezéshez szükséges mezők kiemelve | nem | megvan (`flOnly.tsx`), jelöletlen → HJ-054 |
| FLI-15 | A tervbe tett lemondás is importálható | igen | megvan (szkript), jelöletlen → HJ-054 |
| FLI-16 | A naptár oktatói sorában egy foglalásra kattintva … | nem | megvan (szkript), jelöletlen → HJ-054 |
| KIT-02 | A lista növendék, azon belül feladat szerint választható | igen | megvan, jelöletlen → HJ-054 |
| LIM-04 | Pihenőidő ellenőrzése oktatónál és növendéknél | nem | megvan (pihenő-szabályok), jelöletlen → HJ-054 |
| NOV-07 | Növendékenként megadható a briefing preferált időtartama | igen | elvetve (2026-12-05) → HJ-047 |
| SZB-07 | Szimulátor is foglalható, az időjárás nem korlátozza | igen | megvan (`badWeatherFit`), jelöletlen → HJ-054 |
| SZB-18 | Lehetőleg olyan gépekre tesz, amelyek aznap már repülnek | igen | megvan (`avoidFirstFlight`), jelöletlen → HJ-054 |
| TRV-05 | Minden dilemmához ajánlás és pro-kontra érvek | nem | megvan, jelöletlen → HJ-054 |
| TRV-11 | Mozgatáskor azonnal újraellenőrzi a feltételeket | nem | megvan (próbaterv), jelöletlen → HJ-054 |

Szándékosan későbbre tett vagy elvetett, ezért nem hiány: ADT-09, ERF-06, LIM-07, NOV-09, NOV-10, NOV-11, TRV-13.
További 31 követelményre van kód, de nincs teszt; a listát a szkript adja.
