// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { screen, within } from '@testing-library/react'
import { createWeekPlan } from '../../src/core/draft/weekPlan'
import type { BookingRequest } from '../../src/core/model/planning'
import { api } from '../../src/renderer/src/bridge'
import { click, FIXED_NOW, goTo, mainButton, renderApp, settle, useUiHarness, waitForData } from './harness'

/**
 * Csapat-dilemma: a közös kezdés kézzel, a térképen (HJ-083, KBR-07). A négyfős csapat (hosszú, nappali repülésekkel) a
 * héten egyik napon sem fér be együtt; a térképen választott helyre a motor együtt teszi.
 */
const member = (id: string, studentId: string): BookingRequest => ({
  id,
  kind: 'flight',
  studentIds: [studentId],
  taskSelectionMode: 'none',
  durations: { briefing: 45, main: 150, debriefing: 30 },
  daylightOnly: true,
  origin: 'manual',
  briefingTeamId: 'T',
})

describe('felület: csapat-dilemma kézi időponttal', () => {
  useUiHarness()

  it('a térkép a csapat közös kezdését kínálja, a választott helyre a csapat együtt kerül', async () => {
    const requests = ['demo-n1', 'demo-n2', 'demo-n3', 'demo-n4'].map((n, i) => member(`csapat-${i + 1}`, n))
    const week = createWeekPlan('2026-11-16', FIXED_NOW)
    await api.saveWeekPlan({ ...week, requests, selectedStudentIds: requests.flatMap((r) => r.studentIds) })
    renderApp()
    await waitForData()
    await settle()
    await goTo('Dilemmák')

    const main = document.querySelector('main.content') as HTMLElement
    expect(within(main).getByText('Mi legyen a közös briefing csapattal?')).toBeTruthy()
    expect(within(main).getByRole('heading', { name: 'A csapat közös kezdése a térképen' })).toBeTruthy()
    expect(within(main).getByText('Közös kezdés')).toBeTruthy()
    // A kijelölt hely részletei: mind a négy tag repülése.
    expect(main.querySelectorAll('.pick-detail li').length).toBeGreaterThanOrEqual(4)

    await click(mainButton(/^Foglalás/))
    expect(screen.queryByText('Mi legyen a közös briefing csapattal?')).toBeNull()
    const plan = await api.loadWeekPlan('2026-11-16')
    const decisions = plan!.decisions.filter((d) => d.kind === 'assign')
    expect(decisions.map((d) => [d.requestId, d.kind === 'assign' ? d.team : undefined])).toEqual([
      ['csapat-1', 'T'],
      ['csapat-2', 'T'],
      ['csapat-3', 'T'],
      ['csapat-4', 'T'],
    ])
    // Közös kezdés: minden tag döntése ugyanazzal a kezdéssel.
    expect(new Set(decisions.map((d) => (d.kind === 'assign' ? d.slot.start : '')))).toHaveProperty('size', 1)
  }, 90_000)
})
