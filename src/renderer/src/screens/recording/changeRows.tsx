import { completeMove, markCancelled } from '@core/draft/weekPlan'
import type { PlannedTeam, PlanResult, Proposal, Slot, TeamUnit } from '@core/model/planning'
import { Button } from '../../components/ui'
import { teamName } from '../../components/teams'
import { MoveDates } from '../../components/weekWatch'
import { resourceLabel, timeOf } from '../../format'
import { RecField } from './fields'
import { rowShell, type RowKit } from './rowKit'
import { STATUS } from './rows'

/** A FlightLoggerben elvégzendő változtatások sorai (9.7): áthelyezés, elengedés, várakozás, lemondás (refaktor-terv 5.7). */
export function changeRowViews(kit: RowKit) {
  const { app, bundle, timezone, weekPlan, manual, hasEntry, chip, dateTime, who, metaOf, revertButton, nowIso, teams, rowStatus, proposalStatus } = kit
  /**
   * Tervbe tett áthelyezés (9.7): a FlightLoggerben a meglévő foglalást kell átírni az új helyre;
   * ha a foglalás összetétele változik (közös foglalásból kiválás, KBR-13), új foglalás kell, és a régit
   * le kell mondani. A közös foglalásban bent maradó is saját foglalást kap a repülése idejére, a
   * briefing az igénye szerint (a kiválás jelölése hozza, `companionOf`).
   */
  const changeRow = (p: Proposal, change: NonNullable<Proposal['change']>) => {
    const w = who(p.requestId)
    const k = `chg:${p.requestId}`
    const mark = weekPlan.flChanges?.[p.requestId]
    const companionOf = mark?.kind === 'move' ? mark.companionOf : undefined
    const newBooking = change.shared || change.rebook
    const why = companionOf
      ? `A közös foglalás megszűnik (${who(companionOf).students || 'a társa'} kiválik belőle): saját foglalást kap a repülése idejére, a briefing az igénye szerint.`
      : 'A foglalás összetétele változik, ezt a FlightLogger nem engedi átírni: új foglalást kap.'
    const how = !change.from
      ? manual
        ? 'A FlightLogger-foglalás a legutóbbi frissítés szerint már nincs meg: vedd fel újként ide.'
        : 'A régi foglalás már nincs meg: az import újként veszi fel.'
      : change.shared
        ? manual
          ? 'Közös foglalásból válik ki: vegyél fel neki új foglalást ide. A közös foglaláson más is van, akinek a héten nincs teendője: azt kézzel rendezd.'
          : 'Közös foglalásból válik ki: az import új foglalást vesz fel neki. A közös foglaláson más is van, akinek a héten nincs teendője: azt kézzel rendezd.'
        : change.rebook
          ? `${why} ${
              change.created
                ? `Az új foglalás már a FlightLoggerben van; a régit ${manual ? 'mondd le' : 'az import lemondja'}.`
                : manual
                  ? 'Vegyél fel új foglalást ide, és a régit mondd le.'
                  : hasEntry(p.requestId, 'single') || hasEntry(p.requestId, 'unit')
                    ? 'Az import a régit lemondja, és újat vesz fel.'
                    : 'A régi foglalás idejére esik: az importba a régi lemondásával együtt kerül, amikor a többiek helye is eldőlt.'
            }`
          : manual
            ? 'A FlightLoggerben a meglévő foglalást írd át az új helyre, ne vegyél fel újat.'
            : 'Az import a meglévő foglalást írja át az új helyre.'
    return rowShell({
      id: k,
      kind: 'change',
      time: `${timeOf(p.slot.start, timezone)}–${timeOf(p.slot.end, timezone)}`,
      title: w.students,
      meta: metaOf(w.detail, resourceLabel(bundle, p.slot.resourceId ?? p.slot.classroomId)),
      status: proposalStatus(p),
      extra: (
        <>
          {change.from && <MoveDates from={change.from} to={p.slot} bundle={bundle} tz={timezone} />}
          <span className="small muted">{how}</span>
        </>
      ),
      actions: (
        <>
          {manual && (
            <Button
              small
              variant="primary"
              // Új foglalásnál az azonosítót a frissítés párosítja (a régi foglalás azonosítója nem az övé).
              onClick={() => app.updatePlan((plan) => completeMove(plan, p.requestId, p.slot, nowIso(), newBooking ? null : undefined))}
              title={newBooking ? 'A FlightLoggerben felvettem az új foglalást, és a régit lemondtam' : 'A FlightLoggerben átírtam a foglalást erre a helyre'}
            >
              {newBooking ? 'Kész a FlightLoggerben' : 'Áthelyeztem'}
            </Button>
          )}
          {revertButton([p.requestId], companionOf ? 'A kiválás visszavonása: a közös foglalás marad, ahol a FlightLoggerben van' : 'A foglalás marad, ahol a FlightLoggerben van')}
        </>
      ),
      body: manual && (
        <div className="rec-fields">
          <RecField label="Új kezdés">{dateTime(`${k}-1`, p.slot.start)}</RecField>
          {p.slot.flightStart && <RecField label="Repülés kezdete">{dateTime(`${k}-2`, p.slot.flightStart)}</RecField>}
          {p.slot.flightEnd && <RecField label="Repülés vége">{dateTime(`${k}-3`, p.slot.flightEnd)}</RecField>}
          <RecField label="Vége">{dateTime(`${k}-4`, p.slot.end)}</RecField>
          <RecField label={w.kind === 'theory' ? 'Terem' : 'Gép'}>{chip(`${k}-r`, resourceLabel(bundle, p.slot.resourceId ?? p.slot.classroomId))}</RecField>
        </div>
      ),
    })
  }

  /**
   * Újratervezésre elengedett FlightLogger-foglalás (9.7), amelynek a motor még nem talált helyet:
   * a Dilemmáknál dől el (vállalás, csere, erőltetés, halasztás). Addig a FlightLoggerben nincs teendő.
   */
  const releasedRow = (m: PlanResult['plannedMoves'][number], from: Slot) => {
    const w = who(m.requestId)
    return rowShell({
      id: `rel:${m.requestId}`,
      kind: 'change',
      time: `${timeOf(from.start, timezone)}–${timeOf(from.end, timezone)}`,
      title: w.students,
      meta: metaOf(w.detail, resourceLabel(bundle, from.resourceId ?? from.classroomId)),
      status: STATUS.dilemma,
      extra: <span className="small muted">Újratervezés alatt: a héten nincs tiszta helye, a Dilemmáknál döntesz róla. Addig a FlightLoggerben nincs teendő.</span>,
      actions: (
        <>
          <Button small variant="primary" onClick={() => app.navigate('dilemmas')}>
            Dilemmák →
          </Button>
          {revertButton([m.requestId], 'Az újratervezés visszavonása: a foglalás marad, ahol a FlightLoggerben van')}
        </>
      ),
    })
  }

  /** Nyitott dilemmára váró igény (HJ-070): ideiglenes helyen van, az import addig kihagyja. */
  const waitingRow = (p: Proposal) => {
    const w = who(p.requestId)
    return rowShell({
      id: `wait:${p.requestId}`,
      kind: 'change',
      time: `${timeOf(p.slot.start, timezone)}–${timeOf(p.slot.end, timezone)}`,
      title: w.students,
      meta: metaOf(w.detail, resourceLabel(bundle, p.slot.resourceId ?? p.slot.classroomId)),
      status: STATUS.dilemma,
      extra: (
        <span className="small muted">
          Ideiglenes hely: egy nyitott dilemma döntésétől függ, ezért az import addig kihagyja{p.change?.from ? ', és a FlightLoggerben a régi helyén marad' : ''}. Döntés után a
          végleges helyén jelenik meg.
        </span>
      ),
      actions: (
        <Button small variant="primary" onClick={() => app.navigate('dilemmas')}>
          Dilemmák →
        </Button>
      ),
    })
  }

  /**
   * Tervbe tett lemondás (9.7): a FlightLogger-foglalást le kell mondani; közös foglalásnál utána a társnak
   * újat kell felvenni ugyanarra az időre (KBR-13). Az igény halasztott.
   */
  const cancelRow = (c: PlanResult['plannedCancels'][number]) => {
    const w = who(c.requestId)
    // A közös foglalás bent maradói saját foglalást kapnak (KBR-13); ők a saját soruknál látszanak.
    const mates = Object.entries(weekPlan.flChanges ?? {})
      .filter(([, x]) => x.kind === 'move' && x.companionOf === c.requestId)
      .map(([id]) => who(id).students)
      .filter(Boolean)
    const matesText = mates.length > 0 ? ` A közös foglalás megszűnik: ${mates.join(', ')} saját foglalást kap a repülése idejére.` : ''
    const how = c.done
      ? 'Kész; a következő frissítés megerősíti.'
      : c.shared
        ? 'Halasztva a következő hétre. Közös foglalás, amelyen más is van, akinek a héten nincs teendője: a növendék nem vehető ki belőle, ezért a FlightLoggerben kézzel rendezd.'
        : manual
          ? `Halasztva a következő hétre: a FlightLoggerben ezt a foglalást mondd le.${matesText}`
          : hasEntry(c.requestId, 'cancel')
            ? `Halasztva a következő hétre: az import megnyitja a foglalást lemondásra.${matesText}`
            : `Halasztva a következő hétre.${matesText} A lemondás akkor kerül az importba, amikor a társnak is megvan az új helye.`
    return rowShell({
      id: `cnc:${c.requestId}`,
      ...(c.done ? {} : { kind: 'change' as const }),
      time: `${timeOf(c.slot.start, timezone)}–${timeOf(c.slot.end, timezone)}`,
      title: w.students,
      meta: metaOf(w.detail, resourceLabel(bundle, c.slot.resourceId ?? c.slot.classroomId)),
      status: rowStatus({ kind: 'cancel', c, start: c.slot.start }),
      extra: <span className="small muted">{how}</span>,
      actions: (
        <>
          {manual && !c.done && (
            <Button
              small
              variant="primary"
              onClick={() => app.updatePlan((plan) => markCancelled(plan, c.requestId, nowIso()))}
              title={c.shared ? 'A FlightLoggerben elvégeztem' : 'A FlightLoggerben lemondtam a foglalást'}
            >
              {c.shared ? 'Kész a FlightLoggerben' : 'Lemondtam'}
            </Button>
          )}
          {revertButton([c.requestId], 'Kiveszem a tervből: a foglalás marad, a halasztás megszűnik')}
        </>
      ),
    })
  }

  /**
   * Áthelyezendő csapatfoglalás (KBR-11, 9.7): a FlightLoggerben a meglévő foglalást kell átírni a
   * csapat új idejére; párnál a repülési ablak a két tag repülése a cserével együtt.
   */
  const unitChangeRow = (team: PlannedTeam, unit: TeamUnit, members: readonly Proposal[]) => {
    const k = `uchg:${unit.requestIds.join('+')}`
    const first = members[0]
    const change = first?.change
    if (!first || !change) return null
    const label = teams.find((t) => t.id === team.teamId)
    const to = { ...first.slot, flightStart: unit.flightStart, flightEnd: unit.flightEnd }
    // Felbomló vagy új összetételű pár: a FlightLogger nem engedi átírni, új foglalás kell (KBR-13, FLI-14).
    const rebook = members.some((m) => m.change?.rebook)
    const how = !change.from
      ? manual
        ? 'A FlightLogger-foglalás a legutóbbi frissítés szerint már nincs meg: vedd fel újként ide.'
        : 'A régi foglalás már nincs meg: az import újként veszi fel.'
      : rebook
        ? manual
          ? 'A foglalás összetétele változik, ezt a FlightLogger nem engedi átírni: vegyél fel új foglalást ide, és a régit mondd le.'
          : 'A foglalás összetétele változik, ezt a FlightLogger nem engedi átírni: az import új foglalást vesz fel, és a régit lemondja.'
        : manual
          ? 'A FlightLoggerben a meglévő foglalást írd át a csapat új idejére, ne vegyél fel újat.'
          : 'Az import a meglévő foglalást írja át a csapat új idejére.'
    return rowShell({
      id: k,
      kind: 'change',
      time: `${timeOf(first.slot.start, timezone)}–${timeOf(first.slot.end, timezone)}`,
      title: members.map((m) => who(m.requestId).students || '–').join(' + '),
      meta: metaOf(
        `Közös briefing: ${label ? teamName(label) : 'csapat'}, ${team.units.indexOf(unit) + 1}/${team.units.length}. foglalás`,
        `${unit.bookingType === 'multiStudent' ? 'többnövendékes repülés' : 'repülés'} ${timeOf(unit.flightStart, timezone)}–${timeOf(unit.flightEnd, timezone)}`,
        resourceLabel(bundle, unit.resourceId),
      ),
      status: STATUS.move,
      extra: (
        <>
          {change.from && <MoveDates from={change.from} to={to} bundle={bundle} tz={timezone} />}
          <span className="small muted">{how}</span>
        </>
      ),
      actions: (
        <>
          {manual && (
            <Button
              small
              variant="primary"
              onClick={() => app.updatePlan((plan) => members.reduce((acc, m) => completeMove(acc, m.requestId, m.slot, nowIso(), rebook ? null : undefined), plan))}
              title={rebook ? 'A FlightLoggerben felvettem az új foglalást, és a régit lemondtam' : 'A FlightLoggerben átírtam a foglalást erre a helyre'}
            >
              {rebook ? 'Kész a FlightLoggerben' : 'Áthelyeztem'}
            </Button>
          )}
          {revertButton(
            members.map((m) => m.requestId),
            'A foglalás marad, ahol a FlightLoggerben van',
          )}
        </>
      ),
      body: manual && (
        <div className="rec-fields">
          <RecField label="Új kezdés">{dateTime(`${k}-1`, first.slot.start)}</RecField>
          <RecField label="Repülés kezdete">{dateTime(`${k}-2`, unit.flightStart)}</RecField>
          <RecField label="Repülés vége">{dateTime(`${k}-3`, unit.flightEnd)}</RecField>
          <RecField label="Vége">{dateTime(`${k}-4`, first.slot.end)}</RecField>
          <RecField label="Gép">{chip(`${k}-r`, resourceLabel(bundle, unit.resourceId))}</RecField>
        </div>
      ),
    })
  }

  return { changeRow, releasedRow, waitingRow, cancelRow, unitChangeRow }
}
