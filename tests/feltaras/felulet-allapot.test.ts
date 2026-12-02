import { describe, expect, it } from 'vitest'
import { createWeekPlan, markExported, type WeekPlan } from '../../src/core/draft/weekPlan'
import { hasWatchable } from '../../src/renderer/src/planInput'
import { at, DAYS, flight, PLANNED_AT, theory } from '../fixtures/syntheticWeek'

/**
 * Hibafeltárás – G terület: a felület állapota és munkafolyamata (`src/renderer/src/state.tsx`,
 * `planInput.ts`, `planner.ts`, `recordingState.ts`, `openingsSession.ts`, a képernyők műveletei).
 * A refaktor 1. fázisának bizonyító tesztjei: minden `it.fails` a helyes viselkedést várja el, és a
 * hiba javításakor `it`-re vált. A leletek leírása a `docs/hibajegyzek.md`-ben van (HJ-G…). A React-
 * összetevők időzítési hibái (HJ-029–G5, G7) node-környezetben nem renderelhetők; azokat a
 * hibajegyzék levezetéssel (fájl:sor) bizonyítja. Csak szintetikus adat.
 */

describe('HJ-044: az importtal kiküldött hét figyelése (FLI-08, TRV-15)', () => {
  const slotOn = (day: string, from: string, to: string, extra: { resourceId?: string; classroomId?: string }) => ({ start: at(day, from), end: at(day, to), ...extra })

  it.fails('HJ-044: a csak importba kiküldött (még nem párosított) foglalású hét is figyelendő', () => {
    // Elmélet és feladat nélküli repülés: nincs `lectureId`, nincs rögzítés, nincs elfogadott terv –
    // csak az importcsomag ment ki a FlightLoggerbe (`markExported`, RecordingList „Mind a FlightLoggerbe”).
    const base: WeekPlan = { ...createWeekPlan(DAYS[0]!, PLANNED_AT), requests: [theory('t1', ['n1', 'n2']), flight('f1', 'n3')] }
    const sent = markExported(base, [
      { requestId: 't1', slot: slotOn(DAYS[1]!, '10:00', '11:30', { classroomId: 'r1' }) },
      { requestId: 'f1', slot: slotOn(DAYS[2]!, '09:00', '10:45', { resourceId: 'p1' }) },
    ])
    expect(Object.keys(sent.exportedSlots ?? {})).toEqual(['t1', 'f1'])
    // A FlightLoggerbe kiküldött igényt „lefoglalhatták”: az órás frissítés és a háttérfigyelés ne hagyja ki.
    expect(hasWatchable(sent)).toBe(true)
  })
})
