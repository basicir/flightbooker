#!/usr/bin/env bash
# A frissítési háló próbája (refaktor-terv 6.6): szándékos, apró hibák a frissítés kódjában (src/main/data/refresh.ts
# és refresh/) egyenként. Mindet a háló (refreshNet, requestSaving, pastBookings tesztek) kell elkapja. A forrást utána visszaállítja
# (git checkout), ezért csak tiszta src/main/data mellett fut. A mintát a frissítés fájljaiban keresi, így a kód
# áthelyezése után is működik; ha egy minta már nem szerepel (vagy több helyen is), a próbát kell frissíteni.
# Használat: npm run refresh:proba   (kb. 10 perc)
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
if [[ -n "$(git status --porcelain -- src/main/data/)" ]]; then
  echo "A src/main/data alatt nem mentett módosítás van; a próba visszaállítaná őket. Előbb commitold vagy tedd félre." >&2
  exit 2
fi
log="$(mktemp)"
caught=0
slipped=0
probe() {
  local label="$1" old="$2" new="$3"
  local files
  files="$(grep -rlF -- "$old" src/main/data/refresh.ts src/main/data/refresh)"
  if [[ -z "$files" || "$(echo "$files" | wc -l)" -ne 1 || "$(grep -cF -- "$old" "$files")" -ne 1 ]]; then
    echo "NINCS MEG:  $label (a minta nem szerepel pontosan egyszer – frissítsd a próbát)"
    return
  fi
  python3 -I -c "import sys;p,o,n=sys.argv[1:4];s=open(p,encoding='utf-8').read();open(p,'w',encoding='utf-8').write(s.replace(o,n,1))" "$files" "$old" "$new"
  if GOLDEN_STRICT=0 npx vitest run tests/main/data/refreshNet.test.ts tests/main/data/requestSaving.test.ts tests/main/data/pastBookings.test.ts >"$log" 2>&1; then
    echo "ÁTCSÚSZOTT: $label ($files)"; slipped=$((slipped + 1))
  else
    echo "ELKAPTA:    $label ($files)"; caught=$((caught + 1))
  fi
  git checkout -- "$files"
}
# Részek és összefésülés
probe 'a kész rész a futók között marad (előrehaladás)' 'running.splice(running.indexOf(label), 1)' 'void running'
probe 'a tartományok átfedése elmarad' ': Math.min(toMs, Math.round(fromMs + (i + 1) * step) + overlapMs)' ': Math.min(toMs, Math.round(fromMs + (i + 1) * step))'
probe 'az azonosító szerinti szűrés elmarad (duplikátum)' 'if (seen.has(item.id)) continue' 'void seen'
# Gyorsítótárak
probe 'az előzmény teljes újratöltése 7 → 1 nap' 'export const HISTORY_FULL_REFRESH_DAYS = 7' 'export const HISTORY_FULL_REFRESH_DAYS = 1'
probe 'a változáslekérés átfedése elmarad (előzmény)' 'Math.min(Date.parse(cached.fetchedAt), nowMs) - CATALOG_OVERLAP_MS' 'Math.min(Date.parse(cached.fetchedAt), nowMs)'
probe 'a régi tétel nyer a változott felett (előzmény)' 'uniqueById([changed, cached.items])' 'uniqueById([cached.items, changed])'
probe 'a feladatlista teljes újratöltése 30 → 3 nap' 'export const CATALOG_FULL_REFRESH_DAYS = 30' 'export const CATALOG_FULL_REFRESH_DAYS = 3'
probe 'a jövőbeli keltezésű feladatlista is friss' 'Number.isFinite(cachedAt) && cachedAt <= nowMs && nowMs' 'Number.isFinite(cachedAt) && nowMs'
probe 'a feladatlista 2 év helyett 1 évre' 'splitRange(nowMs - 730 * DAY_MS, nowMs, 4)' 'splitRange(nowMs - 365 * DAY_MS, nowMs, 4)'
probe 'a névjegyzék teljes újratöltése 12 → 1 óra' 'const USER_FULL_REFRESH_MS = 12 * 60 * 60 * 1000' 'const USER_FULL_REFRESH_MS = 60 * 60 * 1000'
# A részek indítása
probe 'a heti foglalások a múltat is kérik' 'Math.max(weekStartMs - DAY_MS, nowMs)' '(weekStartMs - DAY_MS)'
probe 'a korábbi foglalások vége nem a hét vége' 'const pastToMs = Math.min(bookingsFromMs, weekEndMs)' 'const pastToMs = bookingsFromMs'
probe 'a korábbi foglalásokból a növendéké kimarad' '|| m.participantIds.some((id) => relevant.has(id))' '|| false'
probe 'a korábbi foglalások gyorsítótára más növendékekre is jó' '&& covers(cached.userIds) ?' '&& true ?'
probe 'az új növendék haladása nem töltődik le' 'fetchProgress(client, missing)' '[]'
probe 'a haladás változása helyett a régi feladat nyer' 'uniqueById([changed, added, kept])' 'uniqueById([kept, changed, added])'
probe 'a csak saját feladatos gyorsítótár is teljesnek számít (HJ-084)' 'cached?.allInstructors && isFresh(cached, nowMs)' 'cached && isFresh(cached, nowMs)'
probe 'a más oktatóval repült feladatok kimaradnak (HJ-084)' 'return uniqueById([own, ...byStudent])' 'return uniqueById([own])'
probe 'a program alatti feladatok változás helyett mindig teljesen (HJ-084)' 'fetchProgramTrainings(client, id, changedAfter))' 'fetchProgramTrainings(client, id))'
probe 'az egy évnél régebbi repülés is megmarad' 'items: result.entry.items.filter((f) => Date.parse(f.offBlock) >= flightsFromMs) }' 'items: result.entry.items }'
probe 'a ráérés a hét utolsó napja nélkül' '{ fromMs: weekStartMs, toMs: weekEndMs }' '{ fromMs: weekStartMs, toMs: weekEndMs - DAY_MS }'
probe 'az előrejelzés legfeljebb 15 nap' 'Math.min(16, Math.max(1,' 'Math.min(15, Math.max(1,'
# Takarékos kérések (HJ-086)
probe 'a Frissítés gomb sem kér friss listákat' 'manual: { listsMs: 0,' 'manual: { listsMs: 4 * HOUR,'
probe 'hétváltáskor a foglalások sem frissek' 'sharedMs: 10 * MINUTE, weekMs: 0 }' 'sharedMs: 10 * MINUTE, weekMs: HOUR }'
probe 'import után a törölt foglalás megmarad' 'const items = ids.map((b) => byId.get(b.id))' 'const items = [...byId.values()]'
probe 'import után az adat nélküli foglalás kimarad' 'if (items.every((b) => b !== undefined)) {' 'if (items.length > 0) {'
probe 'a haladás változása észrevétlen' 'students: ids.filter((_, i) => hasProgressChange(data[`u${i}`]))' 'students: []'
probe 'a korábbi foglalások hiányzó eleje kimarad' 'fromMs < cachedFrom ? fetchRange(client, fromMs, cachedFrom) : []' '[]'
probe 'a még jövőbeli napok törölt foglalása megmarad (HJ-085)' ': Math.min(Date.parse(usable.to), fetchedAt)' ': Date.parse(usable.to)'
probe 'a közös kérésből kimaradt személy ráérése üres' '?.get(id) ?? (await single(id))' '?.get(id) ?? []'
# A heti adat összerakása
probe 'a hibás ráérés név nélkül (HJ-076)' "const who = directory.people[id]?.name ?? (id === instructorId ? 'oktató' : 'növendék')" "const who = id === instructorId ? 'oktató' : 'növendék'"
probe 'a pótló haladás más növendékekre is jó (HJ-075)' 'return trainings && assigned.every((id) => trainings.userIds.includes(id)) ? trainings : undefined' 'return trainings'
probe 'a pótló repülések szűrés nélkül (HJ-074)' 'items: flights.items.filter((f) => Date.parse(f.offBlock) >= fromMs) }' 'items: flights.items }'
probe 'más növendékek haladása is bekerül' 'items.filter((t) => !t.student || assignedSet.has(t.student.id))' 'items.filter(() => true)'
probe 'az elavult modellek jelzése elmarad' '...(outcome.value.staleModels.length > 0 ? { staleModels: outcome.value.staleModels } : {}),' ''
probe 'a növendék szerep nyer az oktatóé felett' "if (!people[u.id] || role === 'instructor')" 'if (!people[u.id])'
# A vezérlő (refresh.ts)
probe 'a hibás haladásnál a régi előzmény elveszik a mentésben' 'const trainings = nextHistory.trainings ?? previous?.trainings' 'const trainings = nextHistory.trainings'
probe 'a korábbi és a heti foglalás kétszer' 'filter((b) => !seen.has(b.id) && Date.parse' 'filter((b) => Date.parse'
probe 'nincs pótlás a legutóbbi letöltésből (HJ-074, HJ-075)' 'const cached = progressOutcome?.ok === false || !flightsOutcome.ok ? await parts.history : undefined' 'const cached = undefined'
probe 'az időzóna-figyelmeztetés elmarad (HJ-028)' 'if (zoneWarning) errors.push(zoneWarning)' 'void zoneWarning'
rm -f "$log"
echo "Összesen: $caught elkapva, $slipped átcsúszott."
