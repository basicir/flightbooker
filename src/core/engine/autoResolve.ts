import type { Decision, DilemmaType } from '../model/planning'
import { plan, type PlanInput } from './plan'

/**
 * „Versenyek eldöntése az ajánlás szerint” (9.3, H13; régi neve „A többit döntse el a rendszer”, HJ-062). A döntések után új dilemmák keletkezhetnek
 * (a vesztes a következő helyén újra versenyezhet), ezért a gomb addig ismétli magát, amíg
 * van automatikusan eldönthető dilemma. A fix ütközés kézi marad: ott érv nélkül halasztana el
 * egy fix időpontú igényt; a figyelmeztetéses és a „nincs hely” dilemma is az oktatóé.
 */

// A standby elmélet (SZB-15, HJ-072) a „nincs hely” dilemma lehetősége: az oktatóé marad.
export const AUTO_RESOLVABLE: ReadonlySet<DilemmaType> = new Set(['competition'])

/** A döntés megjelölése: a tervezet és a döntéslista külön jelzi (mindhárom döntéstípusnál). */
export function markAuto(d: Decision): Decision {
  switch (d.kind) {
    case 'assign':
    case 'standby':
    case 'defer':
    case 'noStandby':
    case 'teamOff':
      return { ...d, auto: true }
    default:
      return d
  }
}

/** A döntés tartalma az automatikus jelölés nélkül, kulcssorrendtől függetlenül (az ismétlés felismeréséhez). */
function decisionKey(d: Decision): string {
  return JSON.stringify(d, (key, value: unknown) => {
    if (key === 'auto') return undefined
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  })
}

/**
 * Az automatikusan hozott döntések, sorrendben; a bemenet döntései után kell őket fűzni. Már szereplő döntést nem fűz
 * újra (HJ-009): ha az ajánlás visszajátszva megdől, a következő kör ugyanazt ajánlaná. A megdőlt döntés egyszer,
 * üzenettel marad, és ha egy kör nem hoz új döntést, a gomb leáll.
 */
export function autoResolveDecisions(input: PlanInput, maxRounds = 25): Decision[] {
  const added: Decision[] = []
  const seen = new Set(input.decisions.map(decisionKey))
  for (let round = 0; round < maxRounds; round++) {
    const result = plan({ ...input, decisions: [...input.decisions, ...added] })
    const next = result.dilemmas
      .filter((d) => AUTO_RESOLVABLE.has(d.type))
      .flatMap((d) => {
        const o = d.options.find((x) => x.id === d.recommendedOptionId)
        return o ? [o.decision, ...(o.also ?? [])] : []
      })
      .map(markAuto)
      .filter((d) => {
        const key = decisionKey(d)
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
    if (next.length === 0) break
    added.push(...next)
  }
  return added
}
