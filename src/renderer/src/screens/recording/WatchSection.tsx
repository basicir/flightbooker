import { deferBooked, dismissWatch, keepBookedLength, planCancel, planMove, planReplan, planTeamMove, removeFromTeam, replanRequest, restoreDeferred } from '@core/draft/weekPlan'
import { dismissalOf, watchWeatherText, WATCH_NOTICE_MINUTES, type WatchItem } from '@core/engine/weekWatch'
import { localParts, toMs } from '@core/time/zoned'
import { Badge, Button } from '../../components/ui'
import { MoveDates, RESTORE_LOCKED_NOTE, slotLine, watchBadge, weatherLine } from '../../components/weekWatch'
import { dayLabel, requestLabel, resolveText, timeOf } from '../../format'
import { useApp } from '../../state'

/**
 * A hét közbeni figyelés javaslatai (TRV-15), egyenként elfogadhatóan. Az elfogadás csak a
 * foglalási tervbe teszi a változtatást; a FlightLoggerben a lenti listából kell elvégezni (ott az
 * áthelyezés új mezői másolhatók, és a meglévő foglalást kell átírni, nem újat felvinni).
 */
export function WatchSection(props: { items: readonly WatchItem[] }) {
  const app = useApp()
  const { bundle, weekPlan, settings, timezone } = app
  if (!bundle || !weekPlan) return null
  const nowIso = (): string => new Date().toISOString()
  const reqOf = (id: string) => weekPlan.requests.find((r) => r.id === id)
  const keep = (item: WatchItem): void => {
    const d = dismissalOf(item)
    // A módosított hossznál a FlightLogger-foglalás a régi hosszal marad (9.7).
    const resized = (item.kind === 'move' || item.kind === 'atRisk') && item.resized ? item.resized.requestIds : []
    if (d || resized.length > 0) app.updatePlan((p) => (d ? dismissWatch(keepBookedLength(p, resized), item.requestId, d.kind, d.from, nowIso()) : keepBookedLength(p, resized)))
  }
  return (
    <section className="watch-section" aria-label="Javasolt változtatások">
      <div className="rec-day-head">
        <h2>Javasolt változtatások ({props.items.length})</h2>
        <span className="small muted">
          a friss adat szerint; legkorábban {WATCH_NOTICE_MINUTES / 60} óra múlva kezdődő helyre. Az elfogadott javaslat a foglalási tervbe kerül; a FlightLoggerben a lenti
          listából viszed át.
        </span>
      </div>
      {props.items.map((item) => {
        const req = reqOf(item.requestId)
        const k = `w:${item.kind}:${item.requestId}`
        const title = <strong>{requestLabel(bundle, req)}</strong>
        if (item.kind === 'move') {
          const fromWx = weatherLine(bundle, settings, item.from)
          const toWx = weatherLine(bundle, settings, item.to)
          return (
            <article key={k} className={`rec-item watch-item${item.urgent ? ' warn' : ''}`}>
              <header className="rec-head">
                <span className="rec-title">
                  <span>
                    {watchBadge(item)} {item.team ? <strong>Közös briefing csapat ({item.team.members.length} fő)</strong> : title}
                    {item.leavesTeam && <Badge tone="warn">kiválva a csapatból</Badge>}
                  </span>
                  {item.team && (
                    <ul className="plain small">
                      {item.team.members.map((m) => (
                        <li key={m.requestId}>
                          {requestLabel(bundle, reqOf(m.requestId))}: {timeOf(m.from.flightStart ?? m.from.start, timezone)} → {dayLabel(localParts(toMs(m.to.start), timezone).date)}{' '}
                          {timeOf(m.to.flightStart ?? m.to.start, timezone)}
                          {m.bookingId ? '' : ' (még csak a tervben)'}
                        </li>
                      ))}
                    </ul>
                  )}
                  <MoveDates
                    from={item.from}
                    to={item.to}
                    bundle={bundle}
                    tz={timezone}
                    fromNote={item.weather || fromWx ? [item.weather ? `${watchWeatherText(item.weather.from)} idő` : '', fromWx ?? ''].filter(Boolean).join(' · ') : undefined}
                    toNote={item.weather || toWx ? [item.weather ? `${watchWeatherText(item.weather.to)} idő` : '', toWx ?? ''].filter(Boolean).join(' · ') : undefined}
                  />
                </span>
                <span className="rec-actions">
                  <Button
                    small
                    variant="primary"
                    onClick={() =>
                      app.updatePlan((p) => {
                        const team = item.team
                        // A csapat együtt mozog (KBR-11); a kiváló tag a terv csapatából is kikerül.
                        if (team) return planTeamMove(p, team.teamId, team.members.map((m) => ({ requestId: m.requestId, ...(m.bookingId ? { bookingId: m.bookingId } : {}), slot: m.to })), nowIso())
                        if (item.leavesTeam) return planMove(removeFromTeam(p, item.requestId), item.requestId, item.bookingId, item.to)
                        return planMove(p, item.requestId, item.bookingId, item.to)
                      })
                    }
                    title="A terv az új helyet követi; a FlightLoggerben a lenti listából írod át"
                  >
                    Foglalási tervbe teszem
                  </Button>
                  <Button small variant="ghost" onClick={() => keep(item)} title={item.resized ? keepLengthTitle(item.resized.also) : item.urgent ? 'A foglalás marad; amíg itt van, erről nem szólok újra' : 'A foglalás marad; amíg itt van, csak új akadály esetén szólok újra'}>
                    Marad így
                  </Button>
                </span>
              </header>
              <div className="watch-why">
                <ul className="plain small">
                  {item.reasons.map((r) => (
                    <li key={r}>⚠ {resolveText(r, bundle, weekPlan.requests)}</li>
                  ))}
                  {item.pros.map((r) => (
                    <li key={`p${r}`} className="pro">
                      + {r}
                    </li>
                  ))}
                  {item.cons.map((r) => (
                    <li key={`c${r}`} className="con">
                      − {r}
                    </li>
                  ))}
                </ul>
              </div>
            </article>
          )
        }
        if (item.kind === 'atRisk') {
          const detached = item.detached !== undefined
          return (
            <article key={k} className="rec-item watch-item warn">
              <header className="rec-head">
                <span className="rec-title">
                  <span>
                    {watchBadge(item)} {title}
                    {detached && <Badge tone="warn">közös briefing csapat tagja</Badge>}
                  </span>
                  <span className="small">
                    {slotLine(item.from, bundle, timezone)} – a héten nincs tiszta hely, ahová {item.resized ? 'az új hosszal ' : ''}áttehetném{item.weather === 'unflyable' || item.weather === 'marginal' ? ' repülhető idővel' : ''}
                    {detached ? ': a csapattal együtt sem, és kiválva, egyénileg sem' : ''}.
                  </span>
                </span>
                <span className="rec-actions">
                  <Button
                    small
                    variant="primary"
                    onClick={() => app.updatePlan((p) => planReplan(p, item.requestId, item.bookingId, item.detached?.teamId !== undefined))}
                    title={`${detached ? 'Kiválik a közös briefing csapatból (a többiek maradnak), és ' : ''}a FlightLogger-foglalás helyét elengedem: a motor a héten új helyet keres neki. Ha csak figyelmeztetéssel fér be (vagy sehol), a Dilemmáknál döntesz: vállalás, csere, erőltetés vagy halasztás. A FlightLoggerben a lenti listából viszed át.`}
                  >
                    {detached ? 'Leválasztás és újratervezés' : 'Újratervezés a héten'}
                  </Button>
                  <Button variant="defer" small onClick={() => app.updatePlan((p) => planCancel(p, item.requestId, item.bookingId))} title="Az igény a következő hétre kerül; a FlightLoggerben a lenti listából mondod le (közös foglalásból csak őt veszed ki)">
                    Halasztás a foglalási tervbe
                  </Button>
                  <Button small variant="ghost" onClick={() => keep(item)} title={item.resized ? keepLengthTitle(item.resized.also) : 'A foglalás marad; amíg itt van, erről nem szólok újra'}>
                    Marad így
                  </Button>
                </span>
              </header>
              <div className="watch-why">
                <ul className="plain small">
                  {item.reasons.map((r) => (
                    <li key={r}>⚠ {resolveText(r, bundle, weekPlan.requests)}</li>
                  ))}
                  {item.closest && (
                    <li className="con">
                      Legközelebbi lehetőség: {slotLine(item.closest.slot, bundle, timezone)} – itt is akadályoz: {item.closest.reasons.map((r) => resolveText(r, bundle, weekPlan.requests)).join('; ')}.
                    </li>
                  )}
                  {item.blockers && <li className="con">Máshol sincs hely, akadályok: {item.blockers}.</li>}
                </ul>
              </div>
            </article>
          )
        }
        if (item.kind === 'restore') {
          const wx = weatherLine(bundle, settings, item.to)
          return (
            <article key={k} className="rec-item watch-item">
              <header className="rec-head">
                <span className="rec-title">
                  <span>
                    {watchBadge(item)} {title}
                  </span>
                  <span className="small">
                    A következő hétre halasztottad; most van helye: <strong>{slotLine(item.to, bundle, timezone)}</strong>
                    {item.weather ? ` – ${watchWeatherText(item.weather)} idő` : ''}
                    {wx ? <span className="muted"> ({wx})</span> : null}
                  </span>
                  {item.displaced.length > 0 && (
                    <span className="small con-text">Ezzel kiszorul a tervből: {item.displaced.map((id) => requestLabel(bundle, reqOf(id))).join(', ')}.</span>
                  )}
                  {item.moved.length > 0 && <span className="small muted">Ezzel máshová kerül a tervben: {item.moved.map((id) => requestLabel(bundle, reqOf(id))).join(', ')}.</span>}
                </span>
                <span className="rec-actions">
                  <Button small variant="primary" onClick={() => app.updatePlan((p) => restoreDeferred(p, item.requestId, item.to))} title="Visszakerül erre a hétre a javasolt helyre; a FlightLoggerbe a lenti listából viszed fel">
                    Foglalási tervbe teszem
                  </Button>
                  <Button small variant="ghost" onClick={() => keep(item)}>
                    Marad halasztva
                  </Button>
                </span>
              </header>
            </article>
          )
        }
        if (item.kind === 'missing') {
          return (
            <article key={k} className="rec-item watch-item">
              <header className="rec-head">
                <span className="rec-title">
                  <span>
                    {watchBadge(item)} {title}
                  </span>
                  <span className="small">
                    {item.cancelled
                      ? `A FlightLoggerben lemondták ezt a foglalást (${slotLine(item.slot, bundle, timezone)}). Újratervezésnél a motor a mostani időponttól keres új helyet, és újra felviendő lesz; halasztásnál a következő hétre kerül.`
                      : `A legutóbbi frissítés szerint ez a foglalás nincs meg a FlightLoggerben (${slotLine(item.slot, bundle, timezone)}): törölték, másik hétre került, vagy fel sem vitték. Ha most viszed fel, a következő frissítés után ez a jelzés eltűnik.`}
                  </span>
                </span>
                <span className="rec-actions">
                  <Button small onClick={() => app.updatePlan((p) => replanRequest(p, item.requestId, nowIso()))} title="A motor a mostani időponttól keres új helyet; a régi hely és a korábbi kézi döntés megszűnik">
                    {item.cancelled ? 'Újratervezés' : 'Nincs meg – újratervezés'}
                  </Button>
                  <Button small variant="defer" onClick={() => app.updatePlan((p) => deferBooked(p, item.requestId, undefined, nowIso()))} title="A következő hétre kerül">
                    Halasztás
                  </Button>
                  {!item.cancelled && (
                    <Button small variant="ghost" onClick={() => keep(item)} title="A hely továbbra is le van zárva">
                      Megvan, marad
                    </Button>
                  )}
                </span>
              </header>
            </article>
          )
        }
        if (item.kind === 'leftInShared') {
          return (
            <article key={k} className="rec-item watch-item">
              <header className="rec-head">
                <span className="rec-title">
                  <span>
                    {watchBadge(item)} {title}
                  </span>
                  <span className="small">
                    Az igénye már egy másik foglalásé, de a legutóbbi frissítés szerint ebben a közös (többnövendékes) foglalásban is szerepel: {slotLine(item.slot, bundle, timezone)}.
                    A növendék nem vehető ki belőle: a FlightLoggerben mondd le a közös foglalást, és a többieknek vegyél fel újat ugyanarra az időre; utána a következő
                    frissítéssel ez eltűnik.
                  </span>
                </span>
              </header>
            </article>
          )
        }
        return (
          <article key={k} className="rec-item watch-item">
            <header className="rec-head">
              <span className="rec-title">
                <span>
                  {watchBadge(item)} {title}
                </span>
                <span className="small">
                  A következő hétre halasztottad, de a legutóbbi frissítés szerint a FlightLoggerben még foglalva van: {slotLine(item.slot, bundle, timezone)}. Ha már lemondtad, a
                  következő frissítés után ez eltűnik.
                </span>
              </span>
              <span className="rec-actions">
                {app.restoreLocked.includes(item.requestId) ? (
                  <span className="small muted" title={RESTORE_LOCKED_NOTE}>
                    a következő héten már döntöttél róla
                  </span>
                ) : (
                  <Button small variant="ghost" onClick={() => app.updatePlan((p) => ({ ...p, decisions: p.decisions.filter((d) => !(d.kind === 'defer' && d.requestId === item.requestId)) }))} title="A FlightLogger-foglalás marad, a halasztás megszűnik">
                    Mégsem halasztom
                  </Button>
                )}
              </span>
            </header>
          </article>
        )
      })}
    </section>
  )
}

/** A „Marad így” magyarázata a módosított hosszú javaslatnál (9.7). */
function keepLengthTitle(also: 'problem' | 'improve' | undefined): string {
  return `A FlightLogger-foglalás a régi hosszal marad; erről nem szólok újra, amíg a hosszt ismét nem módosítod${also ? ', és amíg itt van, a hely többi gondjáról sem' : ''}`
}
