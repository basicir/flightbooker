---
name: fb-szalak
description: Elvarratlan szálak keresése a Foglalástervezőben – a koncepció követelményeinek (ALP-03, SZB-06 …) nyomon követése a kódig és a tesztekig, félbehagyott vagy csak félig bekötött funkciók, nem használt beállítások és exportok, halott kód, a felületről elérhetetlen motorfunkciók, elavult súgószöveg. Az eredmény a hibajegyzékbe kerül. Akkor használd, ha a felhasználó befejezetlen részeket, lefedetlen követelményeket, hiányzó teszteket vagy halott kódot keres.
argument-hint: "[terület vagy követelménycsoport, pl. FLI vagy src/core/limits – üresen: minden]"
---

# Elvarratlan szálak

Terület: $ARGUMENTS (ha üres: minden).

## 1. Követelmény-nyomkövetés

```bash
bash .claude/skills/fb-szalak/kovetes.sh --csak-hianyos
```

Kimenet (TSV): azonosító, fázis, hány kódfájl, hány tesztfájl hivatkozik rá, rövid szöveg. A teljes lista
kapcsoló nélkül jön. Tételenként döntsd el (olvasd el a követelményt a `docs/koncepcio.md`-ben, és keress a kódban
kulcsszavakra is, nem csak az azonosítóra):

- **megvan, csak jelöletlen** → az azonosító kerüljön a megvalósító kód kommentjébe és a tesztbe (S4);
- **megvan, de nincs teszt** → bizonyító teszt kell (S4, a motorban és az alapszabályoknál S2);
- **részben van meg** → HJ-bejegyzés, mi hiányzik (S2 vagy S3);
- **hiányzik** → HJ-bejegyzés (a fázisa szerint: MVP-nél S2, „2. kör”/„Később”/„Elvetve” tételnél nem hiba).

A `docs/hibajegyzek.md` „Elvarratlan szálak” táblázatában frissítsd a besorolást.

## 2. Félbehagyott és bekötetlen részek

- **Beállítások:** a `src/core/config/schema.ts` minden mezőjére: olvassa-e valami a motorban vagy a felületen?
  Van-e szerkesztője a Beállításokban? (Bekötetlen beállítás = a felhasználó állít valamit, aminek nincs hatása.)
- **Motorfunkciók:** a `src/core/` exportjai közül melyiket nem hívja semmi a `src/` alatt (csak teszt)?
  Gyors keresés: `grep -rn "export function\|export const" src/core` → nevenként `grep -rlw <név> src | wc -l`.
- **Döntéstípusok és figyelmeztetések:** a `src/core/model/planning.ts` minden `Decision`/`DilemmaType`/
  figyelmeztetés-kódja: létrehozza-e a motor, és megjeleníti-e a felület?
- **IPC:** a `src/shared/api.ts` minden csatornája: van-e kezelője a `src/main/ipc.ts`-ben és hívója a felületen?
- **Súgó:** a `src/renderer/src/help/helpContent.ts` olyan funkciót vagy gombot ír-e le, ami már másképp működik
  vagy megszűnt (pl. bemutató mód 2026-11-25 óta nincs)?
- **Dokumentáció:** a `CLAUDE.md` „Felépítés” része és a `docs/*-terv.md` állapota egyezik-e a kóddal.

## 3. Jegyzés és zárás

1. HJ-bejegyzések a `docs/hibajegyzek.md`-be (terület: `elvarratlan szál/<mi>`).
2. Kis, egyértelmű pótlás (hiányzó azonosító egy kommentben) mehet ugyanebben a commitban; minden más csak jegyzék.
3. `npm run typecheck`, `npm run lint`, `npm test`; commit `Feltárás: elvarratlan szálak (HJ-xxx–HJ-yyy)`; push a
   `dev`-re a CLAUDE.md szerint.
4. A felhasználónak: a valódi hiányok listája fázis és súlyosság szerint, és a kérdés, melyik kell még.
