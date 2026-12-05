import { WeekPlanSchema, type WeekPlan } from '../core/draft/weekPlan'
import { formatIssues } from '../core/config/settings'
import { ignored } from './ignoredErrors'

/** Heti tervezetek tárolása hetenként egy fájlban (4. fejezet: Tervezet – helyben tárolt). */

export interface PlanFileSystem {
  readText(path: string): Promise<string | undefined>
  writeText(path: string, text: string): Promise<void>
  rename(from: string, to: string): Promise<void>
}

export interface PlanStore {
  load(weekStart: string): Promise<WeekPlan | null>
  save(plan: WeekPlan): Promise<void>
}

const WEEK = /^\d{4}-\d{2}-\d{2}$/

export function createPlanStore(fs: PlanFileSystem, dir: string): PlanStore {
  const pathOf = (weekStart: string): string => {
    if (!WEEK.test(weekStart)) throw new Error('Érvénytelen hét.')
    return `${dir}/terv-${weekStart}.json`
  }
  /**
   * Egy hét műveletei a hívás sorrendjében, egymás után (HJ-079): a betöltés megvárja az előtte indított mentést, így a
   * gyors hétváltás (a függő mentés kiírása, majd a visszaváltás betöltése) nem olvashatja a régi fájlt. Az előző művelet
   * hibája a következőt nem állítja meg (azt a saját hívója kapja meg).
   */
  const queues = new Map<string, Promise<void>>()
  const inOrder = <T>(path: string, task: () => Promise<T>): Promise<T> => {
    const result = (queues.get(path) ?? Promise.resolve()).then(task)
    const done = result.then(() => undefined, ignored('notBlocking'))
    queues.set(path, done)
    void done.then(() => {
      if (queues.get(path) === done) queues.delete(path)
    })
    return result
  }
  return {
    // `async`: a hibás bemenet elutasított ígéret marad; a sorba állás a hívás pillanatában (az első `await` előtt) történik.
    async load(weekStart) {
      const path = pathOf(weekStart)
      return inOrder(path, async () => {
        const text = await fs.readText(path)
        if (text === undefined) return null
        const parsed = WeekPlanSchema.safeParse(JSON.parse(text))
        if (!parsed.success) throw new Error(`A ${weekStart} heti tervezet hibás:\n${formatIssues(parsed.error.issues).join('\n')}`)
        return parsed.data
      })
    },
    async save(plan) {
      const parsed = WeekPlanSchema.safeParse(plan)
      if (!parsed.success) throw new Error(`A tervezet érvénytelen:\n${formatIssues(parsed.error.issues).join('\n')}`)
      const path = pathOf(parsed.data.weekStart)
      return inOrder(path, async () => {
        await fs.writeText(`${path}.tmp`, `${JSON.stringify(parsed.data, null, 2)}\n`)
        await fs.rename(`${path}.tmp`, path)
      })
    },
  }
}
