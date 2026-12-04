/**
 * Pure boundary tests of the shared item metadata module. The transaction is an
 * in-process tagged-template double: no PostgreSQL server, row lock, privilege
 * or rollback is exercised here.
 */
import type { Sql } from 'postgres'
import { describe, expect, it, vi } from 'vitest'

import { parseBoundedJson } from '../../packages/farm-protocol/src/json.ts'
import {
  ITEM_METADATA_FIELDS,
  ITEM_METADATA_JSON_LIMITS,
  itemMetadataPatchSchema,
  MAX_ITEM_NOTES_LENGTH,
  MAX_ITEM_TAGS,
  MAX_ITEM_TITLE_LENGTH,
  MAX_TAG_LENGTH,
  normalizeItemMetadataPatch,
  readItemMetadata,
  updateItemMetadata,
  validTag,
  type ItemMetadataAudit,
  type ItemMetadataPatch,
  type ItemMetadataVisibility,
  type NormalizedItemMetadataPatch,
} from '../../apps/farm/server/utils/library/item-metadata.ts'

const uniqueTags = (count: number, length = MAX_TAG_LENGTH) =>
  Array.from({ length: count }, (_, index) => `${index}`.padEnd(length, 'x'))

/** The two entry points: the request body schema and the store-side check. */
function both(patch: ItemMetadataPatch) {
  const parsed = itemMetadataPatchSchema.safeParse(patch)
  return {
    schema: parsed.success ? parsed.data : null,
    normalized: normalizeItemMetadataPatch(patch),
  }
}

describe('item metadata public limits', () => {
  it('keeps the published numbers', () => {
    expect({
      title: MAX_ITEM_TITLE_LENGTH,
      tags: MAX_ITEM_TAGS,
      tag: MAX_TAG_LENGTH,
      notes: MAX_ITEM_NOTES_LENGTH,
      fields: ITEM_METADATA_FIELDS,
      json: ITEM_METADATA_JSON_LIMITS,
    }).toEqual({
      title: 200,
      tags: 32,
      tag: 64,
      notes: 2000,
      fields: ['title', 'tags', 'notes'],
      json: {
        maxBytes: 32768,
        maxValues: 40,
        maxDepth: 3,
        maxStringChars: 2000,
      },
    })
  })

  it('lets a body at every limit through the bounded JSON reader', () => {
    // Every character sent as a \uXXXX escape: the largest encoding of a body.
    const escaped = (value: string) =>
      `"${Array.from(
        { length: value.length },
        (_, index) =>
          `\\u${value.charCodeAt(index).toString(16).padStart(4, '0')}`,
      ).join('')}"`
    const body = {
      expectedMetadataRevision: Number.MAX_SAFE_INTEGER,
      title: 'é'.repeat(MAX_ITEM_TITLE_LENGTH),
      tags: uniqueTags(MAX_ITEM_TAGS),
      notes: 'é'.repeat(MAX_ITEM_NOTES_LENGTH),
    }
    const source = `{"expectedMetadataRevision":${body.expectedMetadataRevision},"title":${escaped(body.title)},"tags":[${body.tags.map(escaped).join(',')}],"notes":${escaped(body.notes)}}`
    const read = parseBoundedJson(source, ITEM_METADATA_JSON_LIMITS)
    expect(read).toEqual(body)
    expect(itemMetadataPatchSchema.parse(read)).toEqual(body)
  })
})

describe('item metadata patch boundaries', () => {
  it.each<[string, Omit<ItemMetadataPatch, 'expectedMetadataRevision'>]>([
    ['title of one character', { title: 'a' }],
    ['title at the limit', { title: 't'.repeat(MAX_ITEM_TITLE_LENGTH) }],
    ['astral characters in title and tag', { title: '🧩', tags: ['🧵'] }],
    ['32 tags of 64 characters', { tags: uniqueTags(MAX_ITEM_TAGS) }],
    ['notes at the limit', { notes: 'n'.repeat(MAX_ITEM_NOTES_LENGTH) }],
    ['notes with line breaks and tabs', { notes: 'a\r\n\tb\n' }],
  ])('accepts %s unchanged', (_, change) => {
    const patch = { expectedMetadataRevision: 0, ...change }
    const { schema, normalized } = both(patch)
    expect(schema).toEqual(patch)
    expect(normalized).toEqual({
      ...patch,
      fields: Object.keys(change),
    })
  })

  it.each<[string, Omit<ItemMetadataPatch, 'expectedMetadataRevision'>]>([
    ['empty title', { title: '' }],
    ['whitespace-only title', { title: ' \n\t ' }],
    ['title past the limit', { title: 't'.repeat(MAX_ITEM_TITLE_LENGTH + 1) }],
    ['title with an inner line break', { title: 'a\nb' }],
    ['title with a C1 control', { title: 'a\u0085b' }],
    ['title with DEL', { title: 'a\u007fb' }],
    ['title with a lone high surrogate', { title: 'a\ud800' }],
    ['title with a lone low surrogate', { title: '\udc00a' }],
    ['33 unique tags', { tags: uniqueTags(MAX_ITEM_TAGS + 1) }],
    ['tag past the limit', { tags: ['x'.repeat(MAX_TAG_LENGTH + 1)] }],
    ['tag with an inner tab', { tags: ['a\tb'] }],
    ['tag with a lone surrogate', { tags: ['ok', '\ud800'] }],
    ['notes past the limit', { notes: 'n'.repeat(MAX_ITEM_NOTES_LENGTH + 1) }],
    // Notes are never trimmed, so padding counts.
    ['notes padded past the limit', { notes: ' '.repeat(2001) }],
  ])('refuses %s', (_, change) => {
    expect(both({ expectedMetadataRevision: 0, ...change })).toEqual({
      schema: null,
      normalized: null,
    })
  })

  it('refuses the whole change when only one field is invalid', () => {
    expect(
      both({ expectedMetadataRevision: 0, title: 'ok', notes: 'ok', tags: [] })
        .normalized,
    ).not.toBeNull()
    expect(
      both({
        expectedMetadataRevision: 0,
        title: 'ok',
        notes: 'ok',
        tags: ['a\u0001'],
      }),
    ).toEqual({ schema: null, normalized: null })
  })

  it('measures title and tags after trimming', () => {
    const title = 't'.repeat(MAX_ITEM_TITLE_LENGTH)
    const tag = 'x'.repeat(MAX_TAG_LENGTH)
    const { schema, normalized } = both({
      expectedMetadataRevision: 0,
      title: `  ${title}\n`,
      tags: [`\t${tag}  `],
    })
    expect(schema).toMatchObject({ title, tags: [tag] })
    expect(normalized).toMatchObject({ title, tags: [tag] })
  })

  it('counts tags after dropping blanks and exact duplicates', () => {
    const unique = uniqueTags(MAX_ITEM_TAGS, 4)
    const tags = [
      '  ',
      ...unique,
      ...unique.map((tag) => ` ${tag} `),
      '',
      unique[0]!,
    ]
    const { schema, normalized } = both({ expectedMetadataRevision: 0, tags })
    expect(schema?.tags).toEqual(unique)
    expect(normalized?.tags).toEqual(unique)
    // The caller's array is left alone.
    expect(tags).toHaveLength(MAX_ITEM_TAGS * 2 + 3)
  })

  it('keeps first-seen order and treats case and composition as distinct', () => {
    const tags = ['b', 'PLA', 'pla', ' b ', 'é', 'é', 'PLA']
    const expected = ['b', 'PLA', 'pla', 'é', 'é']
    const { schema, normalized } = both({ expectedMetadataRevision: 0, tags })
    expect(schema?.tags).toEqual(expected)
    expect(normalized?.tags).toEqual(expected)
  })

  it('treats an explicit empty tag list and empty notes as changes', () => {
    for (const [change, fields] of [
      [{ tags: [] }, ['tags']],
      [{ notes: '' }, ['notes']],
      [{ notes: '', tags: [] }, ['tags', 'notes']],
    ] as const) {
      const patch = { expectedMetadataRevision: 2, ...structuredClone(change) }
      const { schema, normalized } = both(patch as ItemMetadataPatch)
      expect(schema).toEqual(patch)
      expect(normalized).toEqual({ ...patch, fields })
    }
    expect(
      both({ expectedMetadataRevision: 2, tags: ['', '  '] }).normalized,
    ).toEqual({ expectedMetadataRevision: 2, tags: [], fields: ['tags'] })
  })

  it('leaves omitted and undefined fields out of the change', () => {
    // Explicit undefined is outside the static type, so it is cast in.
    const loose = (patch: object) => both(patch as ItemMetadataPatch)
    const { schema, normalized } = loose({
      expectedMetadataRevision: 0,
      title: undefined,
      tags: undefined,
      notes: 'only',
    })
    expect(schema?.title).toBeUndefined()
    expect(schema?.tags).toBeUndefined()
    expect(normalized).toStrictEqual({
      expectedMetadataRevision: 0,
      notes: 'only',
      fields: ['notes'],
    })
    expect(
      loose({ expectedMetadataRevision: 0, title: undefined }),
    ).toStrictEqual({ schema: null, normalized: null })
  })

  it('accepts only a non-negative safe-integer revision', () => {
    for (const expectedMetadataRevision of [0, Number.MAX_SAFE_INTEGER]) {
      const { schema, normalized } = both({
        expectedMetadataRevision,
        title: 'a',
      })
      expect(schema?.expectedMetadataRevision).toBe(expectedMetadataRevision)
      expect(normalized?.expectedMetadataRevision).toBe(
        expectedMetadataRevision,
      )
    }
    for (const expectedMetadataRevision of [
      -1,
      0.5,
      Number.MAX_SAFE_INTEGER + 1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      undefined,
      null,
      '0',
    ])
      expect(
        both({ expectedMetadataRevision, title: 'a' } as ItemMetadataPatch),
        String(expectedMetadataRevision),
      ).toEqual({ schema: null, normalized: null })
  })

  it.each<[string, unknown]>([
    ['nothing', undefined],
    ['null', null],
    ['a string', 'title'],
    ['an array', []],
    ['an empty object', {}],
    ['null title', { expectedMetadataRevision: 0, title: null }],
    ['numeric title', { expectedMetadataRevision: 0, title: 1 }],
    ['null tags', { expectedMetadataRevision: 0, tags: null }],
    ['a tag string', { expectedMetadataRevision: 0, tags: 'PLA' }],
    ['a null tag', { expectedMetadataRevision: 0, tags: [null] }],
    ['a nested tag list', { expectedMetadataRevision: 0, tags: [['a']] }],
    ['null notes', { expectedMetadataRevision: 0, notes: null }],
    [
      'an unknown field',
      { expectedMetadataRevision: 0, title: 'a', archived: true },
    ],
    [
      'a caller-chosen field list',
      { expectedMetadataRevision: 0, title: 'a', fields: ['notes'] },
    ],
    [
      'a caller-chosen farm',
      { expectedMetadataRevision: 0, title: 'a', farmId: 'other' },
    ],
  ])('request schema refuses %s', (_, body) => {
    expect(itemMetadataPatchSchema.safeParse(body).success).toBe(false)
  })

  it('bounds a tag or suggestion prefix without trimming it', () => {
    expect(validTag('')).toBe(true)
    expect(validTag(' a ')).toBe(true)
    expect(validTag('x'.repeat(MAX_TAG_LENGTH))).toBe(true)
    expect(validTag('x'.repeat(MAX_TAG_LENGTH + 1))).toBe(false)
    expect(validTag(` ${'x'.repeat(MAX_TAG_LENGTH)}`)).toBe(false)
    expect(validTag('a\u0000')).toBe(false)
    expect(validTag('\ud800')).toBe(false)
  })
})

const target = {
  farmId: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaa1',
  itemId: 'aaaaaaaa-2222-4222-8222-aaaaaaaaaaa2',
}
const stored = {
  id: target.itemId,
  title: 'Original',
  tags: ['PLA', 'brim'],
  archived: false,
  createdAt: 900,
  notes: 'Snapshot',
  metadataRevision: 4,
}

interface Statement {
  text: string
  params: unknown[]
}
interface Fragment {
  strings: TemplateStringsArray
  values: unknown[]
}

/**
 * Tagged-template double. Nested fragments are inlined and every other value is
 * recorded as a bound parameter, so a statement's text never holds input.
 */
function transaction(results: unknown[][]) {
  const statements: Statement[] = []
  const render = (fragment: Fragment, params: unknown[]): string =>
    fragment.strings.reduce((text, part, index) => {
      if (index >= fragment.values.length) return text + part
      const value = fragment.values[index]
      if (typeof value === 'object' && value !== null && 'strings' in value)
        return text + part + render(value as Fragment, params)
      params.push(value)
      return `${text}${part}$${params.length}`
    }, '')
  const tx = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const fragment = { strings, values }
    // Lazy like postgres.js: only an awaited query runs.
    return {
      ...fragment,
      then(
        resolve: (rows: unknown) => unknown,
        reject: (error: unknown) => unknown,
      ) {
        const params: unknown[] = []
        const text = render(fragment, params).replace(/\s+/g, ' ').trim()
        statements.push({ text, params })
        return Promise.resolve(results[statements.length - 1] ?? []).then(
          resolve,
          reject,
        )
      },
    }
  }) as unknown as Sql
  return { tx, statements }
}

const change = (
  patch: Omit<ItemMetadataPatch, 'expectedMetadataRevision'>,
  expectedMetadataRevision = stored.metadataRevision,
): NormalizedItemMetadataPatch =>
  normalizeItemMetadataPatch({ expectedMetadataRevision, ...patch })!

const run = (
  tx: Sql,
  patch: NormalizedItemMetadataPatch,
  audit: ItemMetadataAudit,
  visibility: ItemMetadataVisibility = 'all',
) =>
  updateItemMetadata(tx, {
    target: { ...target, visibility },
    patch,
    audit,
  })

describe('item metadata statements', () => {
  it.each<[ItemMetadataVisibility, boolean]>([
    ['all', false],
    ['unarchived', true],
  ])('scopes a read by farm and item (%s)', async (visibility, filtered) => {
    const { tx, statements } = transaction([[stored]])
    expect(await readItemMetadata(tx, { ...target, visibility })).toEqual(
      stored,
    )
    expect(statements).toHaveLength(1)
    const [select] = statements
    expect(select!.text).toContain(
      'FROM farm.library_items WHERE farm_id=$1::uuid AND id=$2::uuid',
    )
    expect(select!.text.includes('AND archived = false')).toBe(filtered)
    expect(select!.text).not.toContain('FOR UPDATE')
    expect(select!.params).toEqual([target.farmId, target.itemId])
  })

  it('reads null for an item outside the farm', async () => {
    const { tx } = transaction([[]])
    expect(
      await readItemMetadata(tx, { ...target, visibility: 'all' }),
    ).toBeNull()
  })

  it.each<
    [
      string,
      Omit<ItemMetadataPatch, 'expectedMetadataRevision'>,
      [string, string[], string],
    ]
  >([
    [
      'title only',
      { title: 'Renamed' },
      ['Renamed', stored.tags, stored.notes],
    ],
    ['tags only', { tags: ['ABS'] }, [stored.title, ['ABS'], stored.notes]],
    ['notes only', { notes: 'New' }, [stored.title, stored.tags, 'New']],
    ['empty tags', { tags: [] }, [stored.title, [], stored.notes]],
    ['empty notes', { notes: '' }, [stored.title, stored.tags, '']],
  ])(
    'binds omitted fields to their current value: %s',
    async (_, patch, [title, tags, notes]) => {
      const item = { ...stored, title, tags, notes, metadataRevision: 5 }
      const { tx, statements } = transaction([[stored], [item]])
      const audit = vi.fn<ItemMetadataAudit>(async () => {})
      expect(await run(tx, change(patch), audit)).toEqual({ ok: true, item })
      expect(statements[1]!.params).toEqual([
        title,
        tags,
        notes,
        target.farmId,
        target.itemId,
        stored.metadataRevision,
      ])
      expect(audit).toHaveBeenCalledExactlyOnceWith(tx, {
        farmId: target.farmId,
        itemId: target.itemId,
        priorRevision: 4,
        newRevision: 5,
        fields: Object.keys(patch),
      })
    },
  )

  it.each<[ItemMetadataVisibility, boolean]>([
    ['all', false],
    ['unarchived', true],
  ])(
    'locks and updates only the scoped row and metadata columns (%s)',
    async (visibility, filtered) => {
      const { tx, statements } = transaction([
        [stored],
        [{ ...stored, metadataRevision: 5 }],
      ])
      const hostile = "x'; DROP TABLE farm.library_items; --"
      await run(
        tx,
        change({ title: hostile, tags: [hostile], notes: hostile }),
        async () => {},
        visibility,
      )
      expect(statements).toHaveLength(2)
      const [lock, update] = statements
      expect(lock!.text).toContain('WHERE farm_id=$1::uuid AND id=$2::uuid')
      expect(lock!.text.endsWith('FOR UPDATE')).toBe(true)
      expect(lock!.text.includes('AND archived = false')).toBe(filtered)
      expect(lock!.params).toEqual([target.farmId, target.itemId])
      expect(update!.text).toContain(
        'UPDATE farm.library_items SET title=$1, tags=$2, notes=$3, metadata_revision=metadata_revision+1 WHERE farm_id=$4::uuid AND id=$5::uuid AND metadata_revision=$6 RETURNING',
      )
      expect(update!.text).not.toContain('DROP TABLE')
    },
  )

  it.each<[string, unknown[], number, string]>([
    ['a missing or concealed item', [], 4, 'not-found'],
    ['an older expected revision', [stored], 3, 'stale-revision'],
    ['a newer expected revision', [stored], 5, 'stale-revision'],
    [
      'an exhausted revision',
      [{ ...stored, metadataRevision: Number.MAX_SAFE_INTEGER }],
      Number.MAX_SAFE_INTEGER,
      'revision-exhausted',
    ],
  ])(
    'stops before writing or auditing for %s',
    async (_, rows, expected, reason) => {
      const { tx, statements } = transaction([rows])
      const audit = vi.fn<ItemMetadataAudit>(async () => {})
      expect(await run(tx, change({ title: 'x' }, expected), audit)).toEqual({
        ok: false,
        reason,
      })
      expect(statements).toHaveLength(1)
      expect(audit).not.toHaveBeenCalled()
    },
  )

  it('applies the last revision below the safe-integer limit', async () => {
    const prior = Number.MAX_SAFE_INTEGER - 1
    const { tx } = transaction([
      [{ ...stored, metadataRevision: prior }],
      [{ ...stored, metadataRevision: Number.MAX_SAFE_INTEGER }],
    ])
    const audit = vi.fn<ItemMetadataAudit>(async () => {})
    expect(await run(tx, change({ title: 'x' }, prior), audit)).toMatchObject({
      ok: true,
    })
    expect(audit.mock.calls[0]![1]).toMatchObject({
      priorRevision: prior,
      newRevision: Number.MAX_SAFE_INTEGER,
    })
  })

  it('does not retry or audit a conditional update that matched no row', async () => {
    const { tx, statements } = transaction([[stored], []])
    const audit = vi.fn<ItemMetadataAudit>(async () => {})
    expect(await run(tx, change({ title: 'x' }), audit)).toEqual({
      ok: false,
      reason: 'stale-revision',
    })
    expect(statements).toHaveLength(2)
    expect(audit).not.toHaveBeenCalled()
  })

  it('rethrows an audit failure so the transaction is rejected', async () => {
    const { tx } = transaction([[stored], [{ ...stored, metadataRevision: 5 }]])
    const failure = new Error('audit unavailable')
    await expect(
      run(tx, change({ title: 'x' }), async () => {
        throw failure
      }),
    ).rejects.toBe(failure)
  })
})
