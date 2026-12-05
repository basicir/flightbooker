import { revertChange } from '@core/draft/weekPlan'
import { Button, Card } from '../../components/ui'
import { RESTORE_LOCKED_NOTE } from '../../components/weekWatch'
import { dateTimeShort, requestLabel } from '../../format'
import type { DraftKit } from './kit'

/** A terven kívül maradt igények listája (U3) a műveleteikkel; üres listánál nincs kártya. */
export function notPlannedCard(kit: DraftKit) {
  const { app, bundle, result, timezone, requests } = kit
  const cancelPlanned = new Set(result.plannedCancels.map((c) => c.requestId))
  // A következő héten már eldöntött vagy rögzített másolat miatt nem vonható vissza (H07).
  const locked = new Set(app.restoreLocked)
  const lockedNote = RESTORE_LOCKED_NOTE
  const moveMarked = new Map(result.plannedMoves.map((m) => [m.requestId, m]))

  // A terven kívül maradt igények (U3): foglalatlanok és halasztottak.
  const placedIds = new Set(result.proposals.map((p) => p.requestId))
  const recordedIds = new Set(result.recordedInFlightLogger.map((r) => r.requestId))
  const dilemmaIds = new Set(result.dilemmas.flatMap((d) => d.requestIds))
  const notPlanned = requests.filter((r) => !placedIds.has(r.id) && !recordedIds.has(r.id))

  return (
    notPlanned.length > 0 && (
      <Card title={`Nincs a terven (${notPlanned.length})`} className="not-planned">
        <ul>
          {notPlanned.map((r) => {
            const isDeferred = result.deferred.includes(r.id)
            const reason = result.unplaced.find((u) => u.requestId === r.id)?.reason
            return (
              <li key={r.id}>
                <strong>{requestLabel(bundle, r)}</strong>
                <span className="small muted">
                  {cancelPlanned.has(r.id) ? 'halasztva a következő hétre – a FlightLoggerben lemondandó' : isDeferred ? 'halasztva a következő hétre' : (reason ?? 'nincs elhelyezve')}
                  {moveMarked.get(r.id)?.from && ` – a FlightLoggerben még itt van: ${dateTimeShort(moveMarked.get(r.id)!.from!.start, timezone)}`}
                </span>
                {moveMarked.has(r.id) && (
                  <Button small variant="ghost" onClick={() => app.updatePlan((p) => revertChange(p, r.id))} title="A foglalás marad, ahol a FlightLoggerben van">
                    Mégsem (marad a FlightLogger szerint)
                  </Button>
                )}
                {(cancelPlanned.has(r.id) || isDeferred) && locked.has(r.id) ? (
                  <span className="small muted" title={lockedNote}>
                    a következő héten már döntöttél róla
                  </span>
                ) : cancelPlanned.has(r.id) ? (
                  <Button small variant="ghost" onClick={() => app.updatePlan((p) => revertChange(p, r.id))} title="A foglalás marad, ahol a FlightLoggerben van">
                    Lemondás visszavonása
                  </Button>
                ) : isDeferred ? (
                  <Button small variant="ghost" onClick={() => app.updatePlan((p) => ({ ...p, decisions: p.decisions.filter((d) => !(d.kind === 'defer' && d.requestId === r.id)) }))}>
                    Halasztás visszavonása
                  </Button>
                ) : (
                  <>
                    {dilemmaIds.has(r.id) && (
                      <Button small variant="ghost" onClick={() => app.navigate('dilemmas')}>
                        Dilemma megnyitása
                      </Button>
                    )}
                    <Button small variant="defer" onClick={() => app.updatePlan((p) => ({ ...p, decisions: [...p.decisions, { kind: 'defer', requestId: r.id }] }))}>
                      Halasztás
                    </Button>
                  </>
                )}
              </li>
            )
          })}
        </ul>
      </Card>
    )
  )
}
