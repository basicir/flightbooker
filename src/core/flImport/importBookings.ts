import { z } from 'zod'
import type { WeekPlan } from '../draft/weekPlan'
import { bookingSlot } from '../engine/bookingLink'
import { bookingStudentIds } from '../model/bookingStudents'
import { theoryTypeOf, type BookingRequest, type ExistingBooking, type PlannedTeam, type PlanResult, type Proposal, type Slot, type TeamUnit } from '../model/planning'
import { localParts, toMs } from '../time/zoned'

/**
 * FlightLogger-import (5.10, FLI-02, FLI-03, FLI-08): a rögzítési lista tételei a FlightLogger
 * foglalási ablakának szerkezetében, vágólapra másolható csomagként. A csomagot a Tampermonkey-
 * szkript (`tools/tampermonkey/flightlogger-import.user.js`) tölti be a FlightLogger saját
 * ablakába; a mentést mindig az oktató nyomja meg. Visszaigazolás nincs (2026-11-30): az app a
 * FlightLogger friss adatából ismeri fel az elvégzett tételeket (`bookingLink`), az újonnan
 * felvitteket a kiküldött helyük alapján is (`exportedInput`).
 *
 * Tiszta függvények: a neveket és címkéket a hívó adja (`ImportContext`), így a csomag csak a
 * vágólapra kerül, tárolva nem lesz.
 */

export const FL_IMPORT_FORMAT = 'flightbooker-fl-import'
/**
 * 2: a csapat tételei mellett a FlightLoggerben átírandó (áthelyezendő) foglalások is (`update`).
 * A régebbi szkript az ilyen csomagot nem fogadja el, így nem vesz fel újat a meglévő helyett.
 */
export const FL_IMPORT_VERSION = 2

/** A FlightLogger foglalási ablakának típusa (`select#bookingFormTypeSelector` értéke). */
export type FlBookingType = 'Single student' | 'Multi student' | 'Ground lesson' | 'Extra theory' | 'Meeting'

/** A „Create booking” utáni típusválasztó csempéjének felirata. */
export const FL_TILE: Readonly<Record<FlBookingType, string>> = {
  'Single student': 'Single student',
  'Multi student': 'Multi student',
  'Ground lesson': 'Ground training',
  'Extra theory': 'Extra theory',
  Meeting: 'Meeting',
}

const text = z.string().max(300)
const person = z.object({ callSign: z.string().max(40).optional(), name: text })
const student = person.extend({
  /** A program felirata (a FlightLogger magától választja a növendékéét; ezzel ellenőrizhető). */
  program: text.optional(),
  /** A feladat (Session) neve, ahogy a FlightLogger listája mutatja. */
  lesson: text.optional(),
})
const dateTime = z.object({ date: z.string().regex(/^\d{2}\.\d{2}\.\d{4}$/), time: z.string().regex(/^\d{2}:\d{2}$/) })
const minuteOfDay = z.int().min(0).max(48 * 60)

/** Egy meglévő foglalás helye: a nap (ide lapoz a szkript) és az ideje. */
const oldPlace = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), start: z.string().regex(/^\d{2}:\d{2}$/), end: z.string().regex(/^\d{2}:\d{2}$/) })

export const FlImportBookingSchema = z.object({
  /** Stabil kulcs: az igények azonosítói (+ jellel), extra elméletnél a növendékkel (#). */
  id: z.string().min(1).max(1000),
  requestIds: z.array(z.string().min(1).max(200)).min(1).max(20),
  /** Hány tételből áll az igény (extra elméletnél növendékenként egy); a rögzítéshez mind kell. */
  partOf: z.int().min(1).max(50),
  flType: z.enum(['Single student', 'Multi student', 'Ground lesson', 'Extra theory', 'Meeting']),
  tile: text,
  /** Egysoros összefoglaló a listához. */
  label: text,
  /** A kezdés helyi napja (ÉÉÉÉ-HH-NN), a naptár ezt a napot mutatva rajzolja. */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  instructor: person.optional(),
  students: z.array(student).max(50),
  /** Meetingnél a résztvevők (növendékek és az oktató). */
  participants: z.array(person).max(60),
  aircraft: z.object({ id: z.string().max(200), callSign: z.string().max(40), model: text.optional() }).optional(),
  classroom: z.object({ id: z.string().max(200), name: text }).optional(),
  times: z.object({ briefing: dateTime.optional(), start: dateTime, end: dateTime, debriefing: dateTime.optional() }),
  /** Percek a `date` napjának helyi éjfelétől (a naptár szellemképéhez). */
  minutes: z.object({ start: minuteOfDay, end: minuteOfDay, flightStart: minuteOfDay.optional(), flightEnd: minuteOfDay.optional() }),
  comment: z.string().max(2000).optional(),
  /** A foglalás kitöltőszíne (FLI-12): a beállításokból, típusonként; hiányában nincs szín. */
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  /**
   * Elméletnél a további FlightLogger-mezők (FLI-11): Ground trainingnél osztály, program, tárgy,
   * Session type és Session; Extra theorynál program. A feliratok a FlightLogger listáinak szövegei.
   */
  theory: z
    .object({
      className: text.optional(),
      program: text.optional(),
      subject: text.optional(),
      sessionType: text.optional(),
      session: text.optional(),
    })
    .optional(),
  /**
   * Áthelyezés (9.7): a FlightLoggerben a meglévő foglalást kell átírni erre a helyre, nem újat
   * felvenni. A szkript a régi napra lapoz, megnyitja a foglalást (Update booking), átírja az időt,
   * a gépet vagy a termet; a mentést (Update) az oktató nyomja meg.
   */
  update: z
    .object({
      bookingId: z.string().min(1).max(200),
      from: oldPlace,
      /**
       * Régebbi csomagokban: a típust és a növendékeket is át kellett írni. Az app már nem küldi,
       * mert a FlightLogger a meglévő foglalás összetételét nem engedi módosítani: ilyenkor a régit
       * lemondja, és újat vesz fel (KBR-13, FLI-14).
       */
      full: z.boolean().optional(),
    })
    .optional(),
  /**
   * Lemondás (9.7): a meglévő foglalást le kell mondani. A szkript a napjára lapoz, megnyitja,
   * és kiemeli a Cancel gombot; a lemondást (és amit a FlightLogger még kér) az oktató végzi.
   */
  cancel: z.object({ bookingId: z.string().min(1).max(200), from: oldPlace }).optional(),
})
export type FlImportBooking = z.infer<typeof FlImportBookingSchema>

export const FlImportPackageSchema = z.object({
  format: z.literal(FL_IMPORT_FORMAT),
  version: z.literal(FL_IMPORT_VERSION),
  createdAt: z.string().max(40),
  timezone: z.string().max(80),
  /**
   * A hét hétfője: a csomag a hét teljes nyitott listája, ezért a szkript a hét korábbi, még
   * várakozó tételei közül a benne nem szereplőket leveszi (elavultak, 1.10.0-tól).
   */
  weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  bookings: z.array(FlImportBookingSchema).max(500),
})
export type FlImportPackage = z.infer<typeof FlImportPackageSchema>

/** Nevek és címkék a csomaghoz (a felület adja a névjegyzékből). */
export interface ImportContext {
  readonly timezone: string
  /** A tervező oktató (minden foglalás oktatója). */
  readonly instructor?: { readonly callSign?: string; readonly name: string }
  readonly person: (id: string) => { readonly callSign?: string; readonly name: string }
  readonly program: (studentId: string) => string | undefined
  readonly lesson: (lectureId: string) => string | undefined
  readonly aircraft: (resourceId: string) => { readonly id: string; readonly callSign: string; readonly model?: string } | undefined
  readonly classroom: (classroomId: string) => { readonly id: string; readonly name: string } | undefined
  /** Az osztály neve (Ground training „Class” mezője). */
  readonly className?: (classId: string) => string | undefined
  /** A foglalástípus kitöltőszíne a beállításokból (FLI-12); `undefined`: nincs szín. */
  readonly color?: (type: FlBookingType) => string | undefined
}

/** A FlightLogger-típus a beállítások színkulcsán (FLI-12). */
export const FL_COLOR_KEY: Readonly<Record<FlBookingType, 'singleStudent' | 'multiStudent' | 'groundTraining' | 'extraTheory' | 'meeting'>> = {
  'Single student': 'singleStudent',
  'Multi student': 'multiStudent',
  'Ground lesson': 'groundTraining',
  'Extra theory': 'extraTheory',
  Meeting: 'meeting',
}

/** Átírandó FlightLogger-foglalás (9.7): az azonosítója és a mostani helye. */
export interface ImportUpdate {
  readonly bookingId: string
  readonly from: Slot
  /** Régebbi csomagokban: az összetétel is változott (lásd a csomag `update.full` mezőjét). */
  readonly full?: boolean
}

/**
 * A rögzítési lista egy importálható tétele: önálló javaslat vagy a közös briefing egy foglalása.
 * `update`: nem új foglalás, hanem a meglévő átírása erre a helyre.
 */
export type ImportEntry =
  | {
      readonly kind: 'single'
      readonly request: BookingRequest
      readonly proposal: Proposal
      readonly update?: ImportUpdate
      /** Több növendékes extra elméletnél növendékenként a meglévő foglalás (növendék → átírás). */
      readonly perStudent?: Readonly<Record<string, ImportUpdate>>
    }
  | {
      readonly kind: 'unit'
      readonly team: PlannedTeam
      readonly unit: TeamUnit
      readonly members: ReadonlyArray<{ readonly request: BookingRequest; readonly proposal: Proposal }>
      readonly update?: ImportUpdate
    }
  | {
      /**
       * Meglévő foglalás lemondása: tervbe tett lemondás, vagy a foglalás, amelynek minden igénye
       * máshová (új vagy átírt foglalásba) került. `requests`: a foglalás igényei (közös foglalásnál
       * több); `request` az elsője.
       */
      readonly kind: 'cancel'
      readonly request: BookingRequest
      readonly requests?: readonly BookingRequest[]
      readonly requestIds: readonly string[]
      readonly bookingId: string
      readonly slot: Slot
      /** Igaz, ha tervbe tett lemondás (halasztás); hamis, ha csak az áthelyezéseket kíséri. */
      readonly planned: boolean
    }

const pad = (n: number): string => String(n).padStart(2, '0')

function flDateTime(iso: string, tz: string): { readonly date: string; readonly time: string; readonly localDate: string; readonly minutes: number } {
  const p = localParts(toMs(iso), tz)
  const [y, m, d] = p.date.split('-')
  return { date: `${d}.${m}.${y}`, time: `${pad(Math.floor(p.minutes / 60))}:${pad(p.minutes % 60)}`, localDate: p.date, minutes: p.minutes }
}

/** A `date` napjához mért perc (éjfél utáni vég esetén 24 óránál több). */
function minutesFrom(baseDate: string, iso: string, tz: string): number {
  const p = localParts(toMs(iso), tz)
  const days = Math.round((Date.parse(`${p.date}T00:00:00Z`) - Date.parse(`${baseDate}T00:00:00Z`)) / 86_400_000)
  return Math.max(0, Math.min(48 * 60, days * 24 * 60 + p.minutes))
}

const dt = (iso: string, tz: string) => {
  const v = flDateTime(iso, tz)
  return { date: v.date, time: v.time }
}

function studentOf(ctx: ImportContext, request: BookingRequest, studentId: string, withTask: boolean) {
  const p = ctx.person(studentId)
  const program = withTask ? ctx.program(studentId) : undefined
  const lesson = withTask && request.lectureId ? ctx.lesson(request.lectureId) : undefined
  return { ...p, ...(program ? { program } : {}), ...(lesson ? { lesson } : {}) }
}

const labelOf = (who: string, what: string | undefined, where: string | undefined): string => [who || '–', what, where].filter(Boolean).join(' · ').slice(0, 300)

/** Repülés vagy szimulátor egy javaslatból: Single student, Briefing/Start/End/Debriefing. */
function flightBooking(ctx: ImportContext, request: BookingRequest, proposal: Proposal): FlImportBooking {
  const slot = proposal.slot
  const tz = ctx.timezone
  const base = flDateTime(slot.start, tz)
  const flightStart = slot.flightStart ?? slot.start
  const flightEnd = slot.flightEnd ?? slot.end
  const students = request.studentIds.slice(0, 1).map((id) => studentOf(ctx, request, id, true))
  const aircraft = slot.resourceId ? ctx.aircraft(slot.resourceId) : undefined
  return {
    id: request.id,
    requestIds: [request.id],
    partOf: 1,
    flType: 'Single student',
    tile: FL_TILE['Single student'],
    label: labelOf(students.map((s) => s.name).join(', '), students[0]?.lesson ?? (request.kind === 'simulator' ? 'szimulátor' : 'repülés'), aircraft?.callSign),
    date: base.localDate,
    ...(ctx.instructor ? { instructor: ctx.instructor } : {}),
    students,
    participants: [],
    ...(aircraft ? { aircraft } : {}),
    times: { briefing: dt(slot.start, tz), start: dt(flightStart, tz), end: dt(flightEnd, tz), debriefing: dt(slot.end, tz) },
    minutes: { start: base.minutes, end: minutesFrom(base.localDate, slot.end, tz), flightStart: minutesFrom(base.localDate, flightStart, tz), flightEnd: minutesFrom(base.localDate, flightEnd, tz) },
    ...commentOf(request, proposal),
  }
}

/** A FlightLogger-komment: a tervezeten adott komment, hiányában az igény FlightLogger-kommentje. */
function commentOf(request: BookingRequest, proposal: Proposal): { readonly comment?: string } {
  const c = proposal.comment ?? request.note
  return c && c.trim() ? { comment: c.trim().slice(0, 2000) } : {}
}

/** Elmélet a típusa szerint (FLI-01); extra elméletnél növendékenként egy tétel. */
function theoryBookings(ctx: ImportContext, request: BookingRequest, proposal: Proposal): FlImportBooking[] {
  const slot = proposal.slot
  const tz = ctx.timezone
  const base = flDateTime(slot.start, tz)
  const classroom = slot.classroomId ? ctx.classroom(slot.classroomId) : undefined
  const common = {
    date: base.localDate,
    ...(classroom ? { classroom } : {}),
    times: { start: dt(slot.start, tz), end: dt(slot.end, tz) },
    minutes: { start: base.minutes, end: minutesFrom(base.localDate, slot.end, tz) },
    ...commentOf(request, proposal),
  }
  const type = theoryTypeOf(request)
  const names = request.studentIds.map((id) => ctx.person(id).name).join(', ')
  const fl = request.flTheory ?? {}
  const pick = (o: Record<string, string | undefined>) => {
    const kept = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v.trim() !== '')) as Record<string, string>
    return Object.keys(kept).length > 0 ? { theory: kept } : {}
  }
  if (type === 'meeting') {
    const participants = [...request.studentIds.map((id) => ctx.person(id)), ...(ctx.instructor ? [ctx.instructor] : [])]
    return [{ id: request.id, requestIds: [request.id], partOf: 1, flType: 'Meeting', tile: FL_TILE.Meeting, label: labelOf(names, 'megbeszélés', classroom?.name), students: [], participants, ...common }]
  }
  if (type === 'extraTheory') {
    const ids = request.studentIds.length > 0 ? request.studentIds : []
    const partOf = Math.max(1, ids.length)
    if (ids.length === 0) {
      return [{ id: request.id, requestIds: [request.id], partOf, flType: 'Extra theory', tile: FL_TILE['Extra theory'], label: labelOf('', 'extra elmélet', classroom?.name), ...(ctx.instructor ? { instructor: ctx.instructor } : {}), students: [], participants: [], ...common, ...pick({ program: fl.program }) }]
    }
    return ids.map((sid) => {
      const s = studentOf(ctx, request, sid, false)
      return {
        id: ids.length > 1 ? `${request.id}#${sid}` : request.id,
        requestIds: [request.id],
        partOf,
        flType: 'Extra theory' as const,
        tile: FL_TILE['Extra theory'],
        label: labelOf(s.name, 'extra elmélet', classroom?.name),
        ...(ctx.instructor ? { instructor: ctx.instructor } : {}),
        students: [s],
        participants: [],
        ...common,
        ...pick({ program: fl.program }),
      }
    })
  }
  const students = request.studentIds.map((id) => studentOf(ctx, request, id, false))
  return [
    {
      id: request.id,
      requestIds: [request.id],
      partOf: 1,
      flType: 'Ground lesson',
      tile: FL_TILE['Ground lesson'],
      label: labelOf(names, fl.subject ? `csoportos elmélet: ${fl.subject}` : 'csoportos elmélet', classroom?.name),
      ...(ctx.instructor ? { instructor: ctx.instructor } : {}),
      students,
      participants: [],
      ...common,
      ...pick({
        className: request.classId ? ctx.className?.(request.classId) : undefined,
        program: fl.program,
        subject: fl.subject,
        sessionType: fl.sessionType,
        session: fl.session,
      }),
    },
  ]
}

/**
 * A közös briefing csapat egy foglalása (KBR-09): pár (Multi student, Student 1 és 2 a saját
 * programjával és feladatával) vagy egyéni. A Briefing és a Debriefing a csapaté, a Start és az
 * End az egység repülése.
 */
function unitBooking(ctx: ImportContext, entry: Extract<ImportEntry, { kind: 'unit' }>): FlImportBooking | undefined {
  const first = entry.members[0]
  if (!first) return undefined
  const tz = ctx.timezone
  const teamSlot: Slot = first.proposal.slot
  const base = flDateTime(teamSlot.start, tz)
  const multi = entry.unit.bookingType === 'multiStudent'
  const type: FlBookingType = multi ? 'Multi student' : 'Single student'
  const students = entry.members.map((m) => studentOf(ctx, m.request, m.request.studentIds[0] ?? '', true)).filter((s) => s.name)
  const aircraft = entry.unit.resourceId ? ctx.aircraft(entry.unit.resourceId) : undefined
  const comment = entry.members.map((m) => m.proposal.comment ?? m.request.note).filter((c) => c && c.trim()).join(' / ')
  return {
    id: entry.unit.requestIds.join('+'),
    requestIds: [...entry.unit.requestIds],
    partOf: 1,
    flType: type,
    tile: FL_TILE[type],
    label: labelOf(students.map((s) => s.name).join(' + '), students.map((s) => s.lesson).filter(Boolean).join(' + ') || 'közös briefing', aircraft?.callSign),
    date: base.localDate,
    ...(ctx.instructor ? { instructor: ctx.instructor } : {}),
    students,
    participants: [],
    ...(aircraft ? { aircraft } : {}),
    times: { briefing: dt(teamSlot.start, tz), start: dt(entry.unit.flightStart, tz), end: dt(entry.unit.flightEnd, tz), debriefing: dt(teamSlot.end, tz) },
    minutes: {
      start: base.minutes,
      end: minutesFrom(base.localDate, teamSlot.end, tz),
      flightStart: minutesFrom(base.localDate, entry.unit.flightStart, tz),
      flightEnd: minutesFrom(base.localDate, entry.unit.flightEnd, tz),
    },
    ...(comment ? { comment: comment.slice(0, 2000) } : {}),
  }
}

/** Egy meglévő foglalás helye a csomagban: a nap, ahová lapozni kell, és az ideje. */
function placeOf(slot: Slot, tz: string): z.infer<typeof oldPlace> {
  const from = flDateTime(slot.start, tz)
  return { date: from.localDate, start: from.time, end: flDateTime(slot.end, tz).time }
}
function updateOf(update: ImportUpdate, tz: string): NonNullable<FlImportBooking['update']> {
  return { bookingId: update.bookingId, from: placeOf(update.from, tz), ...(update.full ? { full: true } : {}) }
}
const withColor = (ctx: ImportContext, b: FlImportBooking): FlImportBooking => {
  const color = ctx.color?.(b.flType)
  return color ? { ...b, color } : b
}

/**
 * Egy tétel FlightLogger-foglalásai (extra elméletnél több is lehet). Átírásnál a meglévő
 * foglalás színéhez nem nyúlunk, és a csomag megjelöli, hogy nem új foglalás; lemondásnál a
 * tétel a meglévő foglalás helyét mutatja.
 */
export function importBookingsFor(ctx: ImportContext, entry: ImportEntry): FlImportBooking[] {
  if (entry.kind === 'cancel') {
    const proposal: Proposal = { requestId: entry.request.id, slot: entry.slot, score: 0, factors: [], warnings: [], standby: false, decidedBy: 'engine', assumptions: [] }
    const base = entry.request.kind === 'theory' ? theoryBookings(ctx, entry.request, proposal)[0] : flightBooking(ctx, entry.request, proposal)
    if (!base) return []
    const { comment: _comment, color: _color, ...rest } = base
    // Közös foglalásnál a címke minden növendéket megnevez (a foglalás az övék volt).
    const all = entry.requests ?? [entry.request]
    const label =
      all.length > 1 ? `lemondás – közös foglalás: ${labelOf(all.flatMap((r) => r.studentIds.map((id) => ctx.person(id).name)).join(' + '), undefined, base.aircraft?.callSign)}` : `lemondás: ${base.label}`
    return [{ ...rest, id: `cancel:${entry.bookingId}`, requestIds: [...entry.requestIds], partOf: 1, label: label.slice(0, 300), cancel: { bookingId: entry.bookingId, from: placeOf(entry.slot, ctx.timezone) } }]
  }
  const list = entry.kind === 'unit' ? [unitBooking(ctx, entry)].filter((b): b is FlImportBooking => b !== undefined) : entry.request.kind === 'theory' ? theoryBookings(ctx, entry.request, entry.proposal) : [flightBooking(ctx, entry.request, entry.proposal)]
  if (entry.kind === 'single' && entry.perStudent) {
    // Növendékenként: akinek van meglévő foglalása, annak átírása; akinek nincs, új foglalás.
    const per = entry.perStudent
    return list.map((b) => {
      const sid = entry.request.studentIds.find((id) => b.id === `${entry.request.id}#${id}` || (entry.request.studentIds.length === 1 && b.id === entry.request.id))
      const u = sid ? per[sid] : undefined
      return u ? { ...b, update: updateOf(u, ctx.timezone) } : withColor(ctx, b)
    })
  }
  if (entry.update) {
    const update = updateOf(entry.update, ctx.timezone)
    return list.slice(0, 1).map((b) => ({ ...b, update }))
  }
  return list.map((b) => withColor(ctx, b))
}

/** A több növendékes extra elmélet meglévő foglalásai növendékenként (ugyanott, ugyanakkor). */
function extraTheorySiblings(request: BookingRequest, known: string, from: Slot, bookings: readonly ExistingBooking[]): Map<string, string> {
  const out = new Map<string, string>()
  const same = (b: ExistingBooking): boolean =>
    b.status !== 'CANCELLED' && toMs(b.start) === toMs(from.start) && toMs(b.end) === toMs(from.end) && (!from.classroomId || b.classroomId === from.classroomId)
  const knownBooking = bookings.find((b) => b.id === known)
  for (const sid of request.studentIds) {
    if (knownBooking && knownBooking.participantIds.includes(sid)) {
      out.set(sid, known)
      continue
    }
    const b = bookings.find((x) => x.id !== known && same(x) && x.participantIds.includes(sid) && ![...out.values()].includes(x.id) && (x.type === 'theory' || x.type === 'classTheory' || x.type === 'other'))
    if (b) out.set(sid, b.id)
  }
  if (out.size === 0) out.set(request.studentIds[0] ?? '', known)
  return out
}

/**
 * A nyitott dilemmára váró igények (HJ-070; a felhasználó döntése, 2026-12-05): amíg a dilemma el nem dől, a helyük
 * változhat, ezért nem kerülnek az importba. Ide tartozik a dilemma minden igénye (a verseny nyertese és vesztese is), az
 * ideiglenes (`dilemmaId`) helyű javaslat, és a közös briefing csapatnál az egész csapat, mert együtt mozog (KBR-08).
 * A standby-dilemma kivétel: a döntése sem a repülést, sem az elmélet saját helyét nem mozdítja.
 */
export function awaitingDecision(result: Pick<PlanResult, 'proposals' | 'teams'> & Partial<Pick<PlanResult, 'dilemmas'>>): ReadonlySet<string> {
  const ids = new Set<string>([
    ...(result.dilemmas ?? []).filter((d) => d.type !== 'standby').flatMap((d) => d.requestIds),
    ...result.proposals.filter((p) => p.dilemmaId).map((p) => p.requestId),
  ])
  for (const t of result.teams) {
    const members = t.units.flatMap((u) => u.requestIds)
    if (members.some((id) => ids.has(id))) for (const id of members) ids.add(id)
  }
  return ids
}

/**
 * A FlightLoggerbe viendő tételek a rögzítési lista sorrendjében (5.10, 9.7), az igényekből:
 * - új foglalás: a még fel nem vitt tételek;
 * - átírás: az áthelyezendő tétel meglévő foglalása (`update`), ha az összetétele nem változik. Ha
 *   változik (közös foglalásból kiválás, felbomló vagy új pár, `rebook`), a FlightLogger a típust és
 *   a növendékeket nem engedi átírni: új foglalás. Egy foglalást csak egy tétel írhat át (időrendben
 *   az első); a többi újat kap. Ha a foglalás a frissítés szerint már nincs meg, új foglalás;
 * - lemondás: a foglalás, amelynek minden igénye máshová kerül vagy halasztott (tervbe tett
 *   lemondás), és már mindegyikük tétele megvan. Közös foglalásból kiválásnál a bent maradó is
 *   áthelyezendő (a tervezet jelöli, KBR-13), így a közös foglalás lemondandó, és mindenki a saját
 *   igénye szerinti új foglalást kapja. Ha a foglaláson olyan növendék is van, akinek nincs áthelyezendő
 *   igénye (például más oktatóé), a foglalás kézi teendő (`shared`).
 * Több növendékes extra elméletnél a növendékenkénti foglalásokat a pillanatképből keresi. A nyitott dilemmára váró
 * igény kimarad (`awaitingDecision`, HJ-070); a régi foglalását addig nem írja át és nem mondja le.
 */
export function openImportEntries(
  result: Pick<PlanResult, 'proposals' | 'teams'> & Partial<Pick<PlanResult, 'plannedCancels' | 'plannedMoves' | 'dilemmas'>>,
  plan: Pick<WeekPlan, 'requests' | 'recording'>,
  bookings: readonly ExistingBooking[] = [],
): ImportEntry[] {
  const reqOf = new Map(plan.requests.map((r) => [r.id, r]))
  const isMove = (p: Proposal): boolean => p.change?.kind === 'move'
  const undecided = awaitingDecision(result)
  const open = (p: Proposal): boolean => !p.standby && !undecided.has(p.requestId) && (isMove(p) || (!p.change && (plan.recording[p.requestId] ?? 'planned') !== 'recorded'))
  // Ha a foglaláson a héten nem áthelyezendő növendék is marad, a régi foglaláshoz nem nyúlunk (kézi teendő).
  const moveOf = (p: Proposal): ImportUpdate | undefined =>
    p.change?.kind === 'move' && p.change.from && !p.change.shared ? { bookingId: p.change.bookingId, from: p.change.from } : undefined
  const unitOf = new Map<string, { readonly team: PlannedTeam; readonly unit: TeamUnit }>()
  for (const t of result.teams) if (t.state === 'placed') for (const u of t.units) for (const id of u.requestIds) unitOf.set(id, { team: t, unit: u })
  const isMultiExtraTheory = (r: BookingRequest): boolean => r.kind === 'theory' && theoryTypeOf(r) === 'extraTheory' && r.studentIds.length > 1

  // Foglalásonként az igények, amelyeknek a tervbe tett változtatása (áthelyezés, lemondás) érinti.
  const holders = new Map<string, Set<string>>()
  const fromOf = new Map<string, { readonly slot: Slot; readonly requestId: string }>()
  const cancelling = new Set<string>()
  const doneBookings = new Set<string>()
  const hold = (bookingId: string, requestId: string, slot: Slot): void => {
    holders.set(bookingId, (holders.get(bookingId) ?? new Set()).add(requestId))
    if (!fromOf.has(bookingId)) fromOf.set(bookingId, { slot, requestId })
  }
  for (const p of result.proposals) {
    const m = !p.standby ? moveOf(p) : undefined
    if (m) hold(m.bookingId, p.requestId, m.from)
  }
  // Az elengedett, még helyet nem kapott áthelyezés is a foglaláshoz tartozik: amíg nincs tétele, a
  // foglalást nem mondjuk le.
  for (const m of result.plannedMoves ?? []) if (m.from && !m.shared) hold(m.bookingId, m.requestId, m.from)
  for (const c of result.plannedCancels ?? []) {
    const request = reqOf.get(c.requestId)
    if (c.shared || !request || isMultiExtraTheory(request)) continue
    if (c.done) doneBookings.add(c.bookingId)
    cancelling.add(c.requestId)
    hold(c.bookingId, c.requestId, c.slot)
  }
  const claimed = new Set<string>()
  const handled = new Set<string>()
  const entries: Array<{ readonly entry: ImportEntry; readonly start: number }> = []
  const seen = new Set<string>()
  const ordered = [...result.proposals].sort((a, b) => toMs(a.slot.start) - toMs(b.slot.start))
  for (const p of ordered) {
    const request = reqOf.get(p.requestId)
    if (!request || !open(p)) continue
    const tu = unitOf.get(p.requestId)
    if (!tu) {
      handled.add(p.requestId)
      // Az új foglalása már a FlightLoggerben van (a régiből kell még kikerülnie).
      if (p.change?.created) continue
      const m = moveOf(p)
      if (m && isMultiExtraTheory(request)) {
        const perStudent: Record<string, ImportUpdate> = {}
        for (const [sid, id] of extraTheorySiblings(request, m.bookingId, m.from, bookings)) {
          if (claimed.has(id) || !sid) continue
          claimed.add(id)
          perStudent[sid] = { bookingId: id, from: m.from }
        }
        entries.push({ entry: { kind: 'single', request, proposal: p, ...(Object.keys(perStudent).length > 0 ? { perStudent } : {}) }, start: toMs(p.slot.start) })
        continue
      }
      let update: ImportUpdate | undefined
      // Csak akkor írható át, ha a foglalás egyedül az övé, és az összetétele nem változik.
      const others = m ? [...(holders.get(m.bookingId) ?? [])].filter((id) => id !== p.requestId) : []
      if (m && !p.change?.rebook && !claimed.has(m.bookingId) && others.length === 0) {
        claimed.add(m.bookingId)
        update = m
      }
      entries.push({ entry: { kind: 'single', request, proposal: p, ...(update ? { update } : {}) }, start: toMs(p.slot.start) })
      continue
    }
    const key = tu.unit.requestIds.join('+')
    if (seen.has(key)) continue
    seen.add(key)
    const members = tu.unit.requestIds
      .map((id) => ({ request: reqOf.get(id), proposal: result.proposals.find((x) => x.requestId === id && !x.standby) }))
      .filter((m): m is { request: BookingRequest; proposal: Proposal } => m.request !== undefined && m.proposal !== undefined)
    if (members.length !== tu.unit.requestIds.length || !members.every((m) => open(m.proposal))) continue
    for (const m of members) handled.add(m.request.id)
    // Az egység egy FlightLogger-foglalás: a tagok közös meglévő foglalását írjuk át, ha az összetétele marad.
    const own = members.map((m) => moveOf(m.proposal)).filter((u): u is ImportUpdate => u !== undefined)
    const primary = own.find((u) => !claimed.has(u.bookingId))
    let update: ImportUpdate | undefined
    if (primary) {
      const memberIds = new Set(members.map((m) => m.request.id))
      const same =
        members.every((m) => moveOf(m.proposal)?.bookingId === primary.bookingId && !m.proposal.change?.rebook) &&
        [...(holders.get(primary.bookingId) ?? [])].every((id) => memberIds.has(id))
      if (same) {
        claimed.add(primary.bookingId)
        update = primary
      }
    }
    entries.push({ entry: { kind: 'unit', team: tu.team, unit: tu.unit, members, ...(update ? { update } : {}) }, start: toMs(tu.unit.flightStart) })
  }

  // Lemondandó foglalások: amelyeket nem írunk át, és minden igényük máshová került (tétele megvan)
  // vagy halasztott. A foglaláson nem maradhat olyan növendék, akinek nincs változtatása.
  for (const [bookingId, ids] of [...holders].sort(([a], [b]) => a.localeCompare(b))) {
    if (claimed.has(bookingId) || doneBookings.has(bookingId)) continue
    if (![...ids].every((id) => handled.has(id) || cancelling.has(id))) continue
    const booking = bookings.find((b) => b.id === bookingId)
    const students = booking ? bookingStudentIds(booking) : undefined
    const covered = new Set([...ids].flatMap((id) => reqOf.get(id)?.studentIds ?? []))
    if (students && students.some((id) => !covered.has(id))) continue
    const from = fromOf.get(bookingId)!
    const requests = [...ids].sort().map((id) => reqOf.get(id)).filter((r): r is BookingRequest => r !== undefined)
    const request = reqOf.get(from.requestId) ?? requests[0]
    if (!request) continue
    claimed.add(bookingId)
    // Közös foglalásnál a teljes foglalás helye (nem egy növendék repülése).
    const slot = booking && requests.length > 1 ? bookingSlot(booking) : from.slot
    entries.push({
      entry: { kind: 'cancel', request, ...(requests.length > 1 ? { requests } : {}), requestIds: [...ids].sort(), bookingId, slot, planned: [...ids].some((id) => cancelling.has(id)) },
      start: toMs(slot.start),
    })
  }
  // Több növendékes extra elmélet tervbe tett lemondása: növendékenként a saját foglalása.
  for (const c of result.plannedCancels ?? []) {
    const request = reqOf.get(c.requestId)
    if (c.done || c.shared || !request || !isMultiExtraTheory(request)) continue
    for (const bookingId of new Set(extraTheorySiblings(request, c.bookingId, c.slot, bookings).values())) {
      if (claimed.has(bookingId)) continue
      claimed.add(bookingId)
      entries.push({ entry: { kind: 'cancel', request, requestIds: [c.requestId], bookingId, slot: c.slot, planned: true }, start: toMs(c.slot.start) })
    }
  }
  // A régi foglalás idejére, ugyanarra a gépre szóló új foglalás (például a közös foglalásban bent
  // maradóé) csak a régi lemondásával együtt jön, különben a FlightLoggerben átfedné a régit.
  const cancelled = new Set(entries.flatMap((e) => (e.entry.kind === 'cancel' ? [e.entry.bookingId] : [])))
  const overlapsOld = (p: Proposal): boolean => {
    const c = p.change
    if (!c?.rebook || !c.from || cancelled.has(c.bookingId) || (c.from.resourceId ?? c.from.classroomId) !== (p.slot.resourceId ?? p.slot.classroomId)) return false
    return toMs(p.slot.start) < toMs(c.from.end) && toMs(c.from.start) < toMs(p.slot.end)
  }
  const waiting = (e: ImportEntry): boolean => (e.kind === 'single' ? overlapsOld(e.proposal) : e.kind === 'unit' && e.members.some((m) => overlapsOld(m.proposal)))
  // Azonos kezdésnél előbb a lemondás: a gép és az idő szabad legyen az új foglalásnak.
  const cancelFirst = (e: ImportEntry): number => (e.kind === 'cancel' ? 0 : 1)
  return entries
    .filter((e) => !waiting(e.entry))
    .sort((a, b) => a.start - b.start || cancelFirst(a.entry) - cancelFirst(b.entry))
    .map((e) => e.entry)
}

/** Az importcsomag szövege (a vágólapra). */
export function importPackageText(bookings: readonly FlImportBooking[], timezone: string, createdAt: string, weekStart?: string): string {
  const pkg: FlImportPackage = { format: FL_IMPORT_FORMAT, version: FL_IMPORT_VERSION, createdAt, timezone, ...(weekStart ? { weekStart } : {}), bookings: [...bookings] }
  return JSON.stringify(pkg)
}
