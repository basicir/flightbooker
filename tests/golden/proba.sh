#!/usr/bin/env bash
# A biztonsági háló próbája (refaktor-terv 0.6): szándékos, apró motorhibák egyenként. Minden hibát egy
# teszt vagy az aranyminta el kell kapjon. A forrást utána visszaállítja (git checkout), ezért csak tiszta
# src/ mellett fut. A minta szövegét a src/core alatt keresi, így a kód áthelyezése után is működik; a befagyasztott
# motormásolatot (src/core/engineLegacy, refaktor-terv 3.0) kihagyja, hogy a hiba az élő motorba kerüljön.
# Használat: npm run golden:proba   (kb. 3 perc)
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
if [[ -n "$(git status --porcelain -- src/)" ]]; then
  echo "A src/ alatt nem mentett módosítás van; a próba visszaállítaná őket. Előbb commitold vagy tedd félre." >&2
  exit 2
fi
log="$(mktemp)"
caught=0
slipped=0
probe() {
  local label="$1" old="$2" new="$3"
  local file
  file="$(grep -rlF --exclude-dir=engineLegacy -- "$old" src/core | head -1)"
  if [[ -z "$file" ]]; then echo "NINCS MEG:  $label (a minta már nem szerepel a kódban – frissítsd a próbát)"; return; fi
  python3 -I -c "import sys;p,o,n=sys.argv[1:4];s=open(p,encoding='utf-8').read();open(p,'w',encoding='utf-8').write(s.replace(o,n,1))" "$file" "$old" "$new"
  if GOLDEN_STRICT=0 npx vitest run tests/core tests/renderer >"$log" 2>&1; then
    echo "ÁTCSÚSZOTT: $label ($file)"; slipped=$((slipped + 1))
  else
    echo "ELKAPTA:    $label ($file)"; caught=$((caught + 1))
  fi
  git checkout -- "$file"
}
probe 'azonos hely tűrése 30→29 perc' 'const SAME_PLACE_TOLERANCE_MS = 30 * MINUTE_MS' 'const SAME_PLACE_TOLERANCE_MS = 29 * MINUTE_MS'
probe 'igények feldolgozási sorrendje fordítva' 'const requests = [...input.requests].sort((a, b) => a.id.localeCompare(b.id))' 'const requests = [...input.requests].sort((a, b) => b.id.localeCompare(a.id))'
probe 'dilemma szűkösség /5→/6' 'return Math.min(1, Math.max(0, 1 - alternatives / 5))' 'return Math.min(1, Math.max(0, 1 - alternatives / 6))'
probe 'dilemmák sorrendje egyenlő hatásnál' 'b.impact - a.impact || a.id.localeCompare(b.id)' 'b.impact - a.impact || b.id.localeCompare(a.id)'
probe 'egyenlő pontnál a későbbi hely nyer' '? a.times.startMs < b.times.startMs' '? a.times.startMs > b.times.startMs'
probe 'hosszú foglalás 12→11 óra' 'const LONG_BOOKING_MS = 12 * HOUR_MS' 'const LONG_BOOKING_MS = 11 * HOUR_MS'
probe 'dilemma-küszöb arányosítása kikapcsolva' 'return flightWeights > 0 ? (base * weightSum(env, kind)) / flightWeights : base' 'return base'
probe 'sorrendfüggetlen feltételek listája' "new Set<Criterion>(['instructorLoad', 'instructorContinuity', 'avoidFirstFlight'])" "new Set<Criterion>(['instructorLoad', 'instructorContinuity'])"
probe 'régen repült szorzó 0,25→0,3' "familiarity === 'other' ? 0.25 : 1" "familiarity === 'other' ? 0.3 : 1"
# Ismert hiány (2026-12-01): az egyenlő súlyú kizáró kódok közti választást egyik teszt sem éri el.
probe 'kizáró kód súlya 40→41 (ismert hiány)' 'aircraftBusy: 40,' 'aircraftBusy: 41,'
rm -f "$log"
echo "Összesen: $caught elkapva, $slipped átcsúszott."
