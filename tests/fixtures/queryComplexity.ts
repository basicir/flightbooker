import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildSchema,
  getNamedType,
  isAbstractType,
  isObjectType,
  Kind,
  parse,
  type GraphQLObjectType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionSetNode,
  type ValueNode,
} from 'graphql'

/**
 * Egy rögzített lekérdezés becsült összetettsége a FlightLogger szabálya szerint: minden mező 1 pont, egy lapozott
 * kapcsolat elemeinek mezői a lapmérettel szorozva. Az élesben kapott „complexity of 12505” hibából (felderítés,
 * 2026-11-10: 100 gép × 125 mező + 5) kikövetkeztetve; a korlát 5000.
 */

export const MAX_COMPLEXITY = 5000

let cached: GraphQLSchema | undefined
const schemaOf = (): GraphQLSchema => (cached ??= buildSchema(readFileSync(join(__dirname, '../../docs/schema.graphql'), 'utf8')))

export function estimateComplexity(source: string, variables: Readonly<Record<string, unknown>>): number {
  const schema = schemaOf()
  const operation = parse(source).definitions.find((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION)!
  const valueOf = (v: ValueNode | undefined): unknown => (v?.kind === Kind.VARIABLE ? variables[v.name.value] : v?.kind === Kind.INT ? Number(v.value) : v?.kind === Kind.BOOLEAN ? v.value : undefined)

  const cost = (set: SelectionSetNode | undefined, type: GraphQLObjectType): number => {
    if (!set) return 0
    let sum = 0
    for (const s of set.selections) {
      const include = s.directives?.find((d) => d.name.value === 'include')
      if (include && valueOf(include.arguments?.[0]?.value) !== true) continue
      if (s.kind === Kind.INLINE_FRAGMENT) {
        const on = s.typeCondition ? schema.getType(s.typeCondition.name.value) : type
        const applies = on === type || (on !== undefined && isAbstractType(on) && schema.isSubType(on, type))
        if (applies) sum += cost(s.selectionSet, type)
        continue
      }
      if (s.kind !== Kind.FIELD) throw new Error('Ismeretlen kijelölés a becslésben.')
      if (s.name.value === '__typename') {
        sum += 1
        continue
      }
      const field = type.getFields()[s.name.value]!
      const target = getNamedType(field.type)
      const child = (inner: SelectionSetNode | undefined): number =>
        isAbstractType(target) ? Math.max(...schema.getPossibleTypes(target).map((t) => cost(inner, t))) : isObjectType(target) ? cost(inner, target) : 0
      const isConnection = target.name.endsWith('Connection')
      if (!isConnection) {
        sum += 1 + child(s.selectionSet)
        continue
      }
      const size = Number(valueOf(s.arguments?.find((a) => a.name.value === 'first')?.value) ?? 100)
      const nodes = s.selectionSet!.selections.find((x) => x.kind === Kind.FIELD && x.name.value === 'nodes')
      const whole = child(s.selectionSet)
      const items = nodes ? child({ kind: Kind.SELECTION_SET, selections: [nodes] }) - 1 : 0
      sum += 1 + (whole - items) + size * items
    }
    return sum
  }
  return cost(operation.selectionSet, schema.getQueryType()!)
}
