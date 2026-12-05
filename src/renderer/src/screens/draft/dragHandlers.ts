import type { Proposal } from '@core/model/planning'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import type { DraftKit } from './kit'
import { RANGE, shifted, SNAP } from './timeline'

/** A tervezett blokk húzása az idővonalon és mozgatása billentyűvel (TRV-10, U9). */
export function dragHandlers(kit: DraftKit) {
  const { result, rows, drag, setDrag, setSelected, trackRef, teamLocked, rowOfProposal, groupOf, moveTo, moveTeamTo } = kit
  const onPointerDown = (e: ReactPointerEvent, p: Proposal): void => {
    // A részben rögzített csapat kezdése kötött. A standby elmélet húzható: máshová téve önálló helyet kap (HJ-072).
    if (p.recorded || (p.teamId !== undefined && teamLocked(p.teamId))) {
      setSelected(p.requestId)
      return
    }
    const track = trackRef.current
    const rowId = rowOfProposal(p)
    const group = groupOf(rowId)
    if (!track || !rowId || !group) return
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
    setDrag({ requestId: p.requestId, startX: e.clientX, group, trackWidth: track.getBoundingClientRect().width, deltaMin: 0, rowId, moved: false })
  }
  const onPointerMove = (e: ReactPointerEvent): void => {
    if (!drag) return
    const deltaMin = Math.round(((e.clientX - drag.startX) / drag.trackWidth) * RANGE / SNAP) * SNAP
    const under = document.elementsFromPoint(e.clientX, e.clientY).find((el) => (el as HTMLElement).dataset['rowId'])
    const rowId = (under as HTMLElement | undefined)?.dataset['rowId']
    const rowGroup = rows.find((r) => r.id === rowId)?.group
    setDrag({ ...drag, deltaMin, rowId: rowId && rowGroup === drag.group ? rowId : drag.rowId, moved: drag.moved || Math.abs(e.clientX - drag.startX) > 4 || rowId !== drag.rowId })
  }
  const onPointerUp = (): void => {
    if (!drag) return
    const p = result.proposals.find((x) => x.requestId === drag.requestId)
    if (p && drag.moved && (drag.deltaMin !== 0 || drag.rowId !== rowOfProposal(p))) {
      if (p.teamId !== undefined) moveTeamTo(p, drag.deltaMin, drag.rowId, drag.group)
      else moveTo(drag.requestId, shifted(p.slot, drag.deltaMin, drag.rowId, drag.group))
    }
    setSelected(drag.requestId)
    setDrag(null)
  }

  /** Billentyűzetes mozgatás (U9): ←/→ 15 perc, ↑/↓ másik hasonló erőforrás. */
  const onBlockKey = (e: ReactKeyboardEvent, p: Proposal): void => {
    if (e.key === 'Enter' || e.key === ' ') {
      setSelected(p.requestId)
      e.preventDefault()
      return
    }
    if (p.recorded || (p.teamId !== undefined && teamLocked(p.teamId))) return
    const rowId = rowOfProposal(p)
    const group = groupOf(rowId)
    if (!rowId || !group) return
    const same = rows.filter((r) => r.group === group)
    const i = same.findIndex((r) => r.id === rowId)
    let delta = 0
    let target = rowId
    if (e.key === 'ArrowLeft') delta = -SNAP
    else if (e.key === 'ArrowRight') delta = SNAP
    else if (e.key === 'ArrowUp' && i > 0) target = same[i - 1]!.id
    else if (e.key === 'ArrowDown' && i < same.length - 1) target = same[i + 1]!.id
    else return
    e.preventDefault()
    if (p.teamId !== undefined) moveTeamTo(p, delta, target, group)
    else moveTo(p.requestId, shifted(p.slot, delta, target, group))
    setSelected(p.requestId)
  }
  return { onPointerDown, onPointerMove, onPointerUp, onBlockKey }
}

export type DragHandlers = ReturnType<typeof dragHandlers>
