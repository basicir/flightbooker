#!/usr/bin/env bash
# Követelmény-nyomkövetés (Foglalástervező): a követelménytáblák (docs/koncepcio.md, majd a többi *-terv.md)
# minden azonosítójához megszámolja, hány kódfájl (src/, tools/) és hány tesztfájl (tests/, a gitignore-olt
# tests/local nélkül) hivatkozik rá. Azonos azonosítónál a koncepcio.md sora az irányadó.
# Kimenet (TSV): azonosító, fázis, kódfájlok, tesztfájlok, rövid szöveg.
# Használat: bash .claude/skills/fb-szalak/kovetes.sh [--csak-hianyos]
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
only_gaps="${1:-}"
sources=(docs/koncepcio.md)
for f in docs/*-terv.md; do
  [[ "$f" == "docs/refaktor-terv.md" ]] || sources+=("$f")
done
grep -hE '^\| *[A-Z]{3}-[0-9]{2} *\|' "${sources[@]}" \
  | awk -F'|' '{
      id=$2; gsub(/ /,"",id)
      if (seen[id]++) next
      text=$3; gsub(/^ +| +$/,"",text); if (length(text) > 70) text=substr(text,1,67)"…"
      phase=$(NF-1); gsub(/^ +| +$/,"",phase)
      print id "\t" phase "\t" text
    }' \
  | sort -t$'\t' -k1,1 \
  | while IFS=$'\t' read -r id phase text; do
      code=$( { grep -rlw --exclude-dir=node_modules -- "$id" src tools 2>/dev/null || true; } | wc -l | tr -d ' ')
      tst=$( { grep -rlw --exclude-dir=local -- "$id" tests 2>/dev/null || true; } | wc -l | tr -d ' ')
      if [[ "$only_gaps" == "--csak-hianyos" && "$code" != "0" && "$tst" != "0" ]]; then continue; fi
      printf '%s\t%s\t%s\t%s\t%s\n' "$id" "$phase" "$code" "$tst" "$text"
    done
