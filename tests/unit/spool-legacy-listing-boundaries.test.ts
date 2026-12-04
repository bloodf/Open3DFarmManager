import { describe, expect, it } from 'vitest'
import {
  paginate,
  parseSort,
  resolveColumn,
  sortKeys,
  sortRows,
  type Direction,
  type Model,
} from '../../apps/farm/server/utils/spool-library/legacy-api/listing.ts'
import type { SpoolExtraFieldDefinition } from '../../apps/farm/server/utils/spool-library/scope.ts'

interface Maker {
  name: string | null
}

interface Item {
  id: number
  name: string | null | undefined
  weight: number | null
  maker: Maker | null
  extra: Record<string, unknown>
}

const MAKER: Model<Maker> = {
  name: 'Maker',
  columns: { name: (row) => row.name },
}

const ITEM: Model<Item> = {
  name: 'Item',
  columns: {
    id: (row) => row.id,
    name: (row) => row.name,
    weight: (row) => row.weight,
  },
  relations: {
    maker: { model: MAKER as Model<never>, get: (row) => row.maker },
  },
}

const item = (id: number, patch: Partial<Item> = {}): Item => ({
  id,
  name: `item-${id}`,
  weight: 100,
  maker: null,
  extra: {},
  ...patch,
})

const field = (
  key: string,
  fieldType: SpoolExtraFieldDefinition['fieldType'],
): SpoolExtraFieldDefinition => ({
  entityType: 'spool',
  key,
  name: key,
  fieldType,
  order: 0,
  unit: null,
  defaultValue: null,
  choices: null,
  multiChoice: false,
})

/** Sorts through the same steps as the find endpoints and returns the ids. */
function order(
  rows: readonly Item[],
  sort: string,
  fields: readonly SpoolExtraFieldDefinition[] = [],
): number[] {
  const parsed = parseSort(sort) as Map<string, Direction>
  const keys = sortKeys(ITEM, parsed, fields)
  if (typeof keys === 'string') throw new Error(keys)
  return sortRows(rows, keys).map((row) => row.id)
}

const unknownField = (path: string) =>
  `Invalid field name '${path}', '${path.split('.')[0]}' is not a valid field on 'Item'.`

describe('Spoolman legacy listing sort', () => {
  it('keeps the input order for ties in both directions without mutating', () => {
    const rows = [item(1), item(2), item(3)]
    const before = [...rows]

    expect(order(rows, 'weight:asc')).toEqual([1, 2, 3])
    expect(order(rows, 'weight:desc')).toEqual([1, 2, 3])
    expect(order(rows, '')).toEqual([1, 2, 3])
    expect(rows).toEqual(before)
    expect(sortRows(rows, [])).not.toBe(rows)
  })

  it('places missing values last in both directions and then breaks their tie', () => {
    const rows = [
      item(1, { name: null, weight: 1 }),
      item(2, { name: 'b' }),
      item(3, { name: undefined, weight: 2 }),
      item(4, { name: 'a' }),
      item(5, { name: '' }),
    ]

    expect(order(rows, 'name:asc,weight:desc')).toEqual([5, 4, 2, 3, 1])
    expect(order(rows, 'name:desc,weight:desc')).toEqual([2, 4, 5, 3, 1])
  })

  it('treats a missing relation as a missing value', () => {
    const rows = [
      item(1),
      item(2, { maker: { name: 'Zed' } }),
      item(3, { maker: { name: null } }),
      item(4, { maker: { name: 'Acme' } }),
    ]

    expect(order(rows, 'maker.name:asc')).toEqual([4, 2, 1, 3])
    expect(order(rows, 'maker.name:desc')).toEqual([2, 4, 1, 3])
  })

  it.each(['asc', 'desc'])(
    'falls through to the next key when overflowing float extras tie (%s)',
    (direction) => {
      for (const stored of ['1e999', '-1e999']) {
        const rows = [
          item(1, { weight: 10, extra: { temp: stored } }),
          item(2, { weight: 30, extra: { temp: stored } }),
          item(3, { weight: 20, extra: { temp: stored } }),
        ]

        expect(
          order(rows, `extra.temp:${direction},weight:asc`, [
            field('temp', 'float'),
          ]),
        ).toEqual([1, 3, 2])
      }
    },
  )

  it('orders overflowing float extras around finite and missing ones', () => {
    const rows = [
      item(1, { extra: { temp: '1e999' } }),
      item(2),
      item(3, { extra: { temp: '5' } }),
      item(4, { extra: { temp: '-1e999' } }),
    ]
    const fields = [field('temp', 'float')]

    expect(order(rows, 'extra.temp:asc', fields)).toEqual([4, 3, 1, 2])
    expect(order(rows, 'extra.temp:desc', fields)).toEqual([1, 3, 4, 2])
  })

  it('applies registered extra keys before built-in columns and ignores unknown ones', () => {
    const rows = [
      item(1, { weight: 1, extra: { rank: '2', ghost: '1' } }),
      item(2, { weight: 2, extra: { rank: '1', ghost: '2' } }),
    ]
    const fields = [field('rank', 'integer')]

    expect(order(rows, 'weight:asc,extra.rank:asc', fields)).toEqual([2, 1])
    expect(order(rows, 'extra.ghost:desc,weight:asc', fields)).toEqual([1, 2])
    expect(order(rows, 'extra.constructor:desc', fields)).toEqual([1, 2])
  })
})

describe('Spoolman legacy listing unknown columns', () => {
  it.each([
    'colour',
    'colour.name',
    'extra',
    'constructor',
    'constructor.name',
    'toString',
    'toString.name',
    '__proto__',
    '__proto__.name',
    'hasOwnProperty.name',
  ])('rejects %s as a field that does not exist', (path) => {
    expect(resolveColumn(ITEM, path)).toBe(unknownField(path))
  })

  it('does not resolve inherited names behind a relation either', () => {
    expect(resolveColumn(ITEM, 'maker.constructor')).toBe(
      "Invalid field name 'constructor', 'constructor' is not a valid field on 'Maker'.",
    )
  })

  it('rejects incomplete and over-nested paths', () => {
    expect(resolveColumn(ITEM, 'maker')).toBe('No field specified for maker')
    expect(resolveColumn(ITEM, 'name.first')).toBe(
      "Field 'name' does not have any nested fields",
    )
  })

  it('fails the whole sort instead of dropping the unknown column', () => {
    const sort = parseSort('name:asc,colour:desc') as Map<string, Direction>

    expect(sortKeys(ITEM, sort, [])).toBe(unknownField('colour'))
  })

  it.each(['name', ':asc', 'name:', 'name:up', 'name:asc:desc'])(
    'rejects the malformed sort %s',
    (sort) => {
      expect(typeof parseSort(sort)).toBe('string')
    },
  )
})

describe('Spoolman legacy listing pagination', () => {
  const rows = [1, 2, 3, 4, 5]

  it.each([
    { limit: null, offset: 0, page: [1, 2, 3, 4, 5] },
    { limit: null, offset: 3, page: [1, 2, 3, 4, 5] },
    { limit: 0, offset: 0, page: [] },
    { limit: 2, offset: 0, page: [1, 2] },
    { limit: 2, offset: 4, page: [5] },
    { limit: 2, offset: 5, page: [] },
    { limit: 2, offset: 50, page: [] },
    { limit: 50, offset: 0, page: [1, 2, 3, 4, 5] },
    { limit: 2, offset: -3, page: [1, 2] },
    { limit: -1, offset: 0, page: [1, 2, 3, 4, 5] },
    { limit: -7, offset: 3, page: [4, 5] },
  ])(
    'returns the page for limit $limit and offset $offset with the full total',
    ({ limit, offset, page }) => {
      const result = paginate(rows, limit, offset)

      expect(result).toEqual({ page, total: 5 })
      expect(result.page).not.toBe(rows)
      expect(rows).toEqual([1, 2, 3, 4, 5])
    },
  )

  it('reports an empty listing as empty', () => {
    expect(paginate([], 10, 10)).toEqual({ page: [], total: 0 })
  })
})
