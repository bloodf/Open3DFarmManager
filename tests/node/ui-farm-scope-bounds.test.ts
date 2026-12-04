import assert from 'node:assert/strict'
import test from 'node:test'
import {
  farmLocation,
  readFarmMemberships,
  readFarmSelectionPage,
  resolveFarmScope,
  type FarmMembershipPage,
} from '../../apps/farm/app/utils/farm-scope.ts'

type Farm = { farmId: string }
type Pages = Record<string, FarmMembershipPage<Farm> | Error>

const A = { farmId: '00000000-0000-4000-8000-00000000000a' }
const B = { farmId: '00000000-0000-4000-8000-00000000000b' }
const C = { farmId: '00000000-0000-4000-8000-00000000000c' }

/** In-process pages keyed by cursor; the empty key is the first page. */
function pagedReader(pages: Pages) {
  const calls: (string | undefined)[] = []
  const read = async (after?: string) => {
    calls.push(after)
    // Fail instead of looping when a cursor guard regresses.
    assert.ok(calls.length <= 10, 'unbounded membership pagination')
    const page = pages[after ?? '']
    assert.ok(page, `unexpected cursor ${after}`)
    if (page instanceof Error) throw page
    return { ...page, farms: [...page.farms] }
  }
  return { read, calls }
}

const malformed: [string, unknown][] = [
  ['null from a valueless query', null],
  ['empty string', ''],
  ['whitespace', ' '],
  ['padded id', ` ${A.farmId} `],
  ['upper-cased id', A.farmId.toUpperCase()],
  ['id prefix', A.farmId.slice(0, -1)],
  ['id with suffix', `${A.farmId}/printers`],
  ['repeated query values', [A.farmId, A.farmId]],
  ['single-element array', [A.farmId]],
  ['stringifiable object', { toString: () => A.farmId }],
  ['boxed string', Object(A.farmId)],
  ['number', 0],
  ['boolean', false],
]

test('a malformed explicit scope never selects a farm', () => {
  for (const [name, requested] of malformed) {
    assert.equal(resolveFarmScope([A], requested), undefined, name)
    assert.equal(resolveFarmScope([A, B], requested), undefined, name)
    assert.equal(resolveFarmScope([A], requested, true), undefined, name)
  }
})

test('a stale selection does not fall back to the remaining membership', () => {
  assert.equal(resolveFarmScope([B], A.farmId), undefined)
  assert.equal(resolveFarmScope([B, C], A.farmId), undefined)
  assert.equal(resolveFarmScope([], A.farmId), undefined)
})

test('an explicit scope returns exactly the matching membership', () => {
  const farms = Object.freeze([A, B, C])
  assert.equal(resolveFarmScope(farms, B.farmId), B)
  assert.equal(resolveFarmScope(farms, C.farmId, true), C)
})

test('implicit scope needs one membership and a complete list', () => {
  assert.equal(resolveFarmScope([A], undefined), A)
  assert.equal(resolveFarmScope([A], undefined, true), undefined)
  assert.equal(resolveFarmScope([], undefined), undefined)
  assert.equal(resolveFarmScope([A, B], undefined), undefined)
})

test('reading memberships keeps order and passes each cursor once', async () => {
  const { read, calls } = pagedReader({
    '': { farms: [A], nextAfter: 'one' },
    one: { farms: [], nextAfter: 'two' },
    two: { farms: [B, C] },
  })
  assert.deepEqual(await readFarmMemberships(read), [A, B, C])
  assert.deepEqual(calls, [undefined, 'one', 'two'])
})

test('a repeated cursor rejects instead of returning a partial list', async () => {
  for (const [pages, expectedCalls] of [
    [
      {
        '': { farms: [A], nextAfter: 'one' },
        one: { farms: [B], nextAfter: 'one' },
      },
      [undefined, 'one'],
    ],
    [
      {
        '': { farms: [A], nextAfter: 'one' },
        one: { farms: [B], nextAfter: 'two' },
        two: { farms: [C], nextAfter: 'one' },
      },
      [undefined, 'one', 'two'],
    ],
  ] satisfies [Pages, (string | undefined)[]][]) {
    const { read, calls } = pagedReader(pages)
    await assert.rejects(readFarmMemberships(read), /Invalid farm cursor/)
    assert.deepEqual(calls, expectedCalls)
  }
})

test('a failed or farm-less later page rejects the whole read', async () => {
  const failure = new Error('synthetic page failure')
  const first = { farms: [A], nextAfter: 'one' }
  const pages: Pages = { '': first, one: failure }

  await assert.rejects(readFarmMemberships(pagedReader(pages).read), failure)
  await assert.rejects(
    readFarmSelectionPage(pagedReader(pages).read, B.farmId),
    failure,
  )
  await assert.rejects(
    readFarmMemberships(async (after) =>
      after ? ({} as FarmMembershipPage<Farm>) : first,
    ),
    TypeError,
  )
})

test('selection keeps the first page unless a later membership is needed', async () => {
  const unneeded: [string, unknown][] = [
    ['unscoped', undefined],
    ['already on the page', A.farmId],
    ['null', null],
    ['repeated values', [B.farmId, B.farmId]],
    ['number', 1],
  ]
  for (const [name, requested] of unneeded) {
    const { read, calls } = pagedReader({
      '': { farms: [A], nextAfter: 'one' },
    })
    const page = await readFarmSelectionPage(read, requested)
    assert.deepEqual(page, { farms: [A], nextAfter: 'one' }, name)
    assert.deepEqual(calls, [undefined], name)
    // The retained cursor keeps a lone first-page farm from becoming implicit.
    assert.equal(
      resolveFarmScope(page.farms, requested, !!page.nextAfter),
      requested === A.farmId ? A : undefined,
      name,
    )
  }
})

test('a scoped route finds a later membership without re-reading page one', async () => {
  const { read, calls } = pagedReader({
    '': { farms: [A], nextAfter: 'one' },
    one: { farms: [B], nextAfter: 'two' },
    two: { farms: [C], nextAfter: null },
  })
  const page = await readFarmSelectionPage(read, C.farmId)
  assert.deepEqual(page, { farms: [A, B, C], nextAfter: null })
  assert.equal(resolveFarmScope(page.farms, C.farmId), C)
  assert.deepEqual(calls, [undefined, 'one', 'two'])
})

test('an unknown scope stays unselected after every page is read', async () => {
  for (const requested of [C.farmId, '']) {
    const { read, calls } = pagedReader({
      '': { farms: [A], nextAfter: 'one' },
      one: { farms: [B] },
    })
    const page = await readFarmSelectionPage(read, requested)
    assert.deepEqual(page, { farms: [A, B], nextAfter: null })
    assert.equal(resolveFarmScope(page.farms, requested), undefined)
    assert.deepEqual(calls, [undefined, 'one'])
  }
})

test('manual pagination returns only the requested page', async () => {
  const { read, calls } = pagedReader({
    one: { farms: [B], nextAfter: 'two' },
  })
  const page = await readFarmSelectionPage(read, A.farmId, 'one')
  assert.deepEqual(page, { farms: [B], nextAfter: 'two' })
  assert.equal(resolveFarmScope(page.farms, A.farmId), undefined)
  assert.deepEqual(calls, ['one'])
})

test('a selected farm replaces a stale farm query and keeps other values', () => {
  const query = Object.freeze({ farm: A.farmId, q: 'Lote 1', tag: ['x', 'y'] })
  assert.deepEqual(farmLocation('/bobinas', B.farmId, query), {
    path: '/bobinas',
    query: { farm: B.farmId, q: 'Lote 1', tag: ['x', 'y'] },
  })
  assert.equal(query.farm, A.farmId)
})

test('without a farm id no farm is invented and a cleared scope stays explicit', () => {
  for (const farmId of [undefined, '']) {
    assert.deepEqual(farmLocation('/farm', farmId), {
      path: '/farm',
      query: {},
    })
    // Clearing a selection sends farm: null, which must survive as explicit.
    const cleared = farmLocation('/farm', farmId, { farm: null })
    // Resolve before deepEqual, whose type assertion narrows the query.
    assert.equal(resolveFarmScope([A], cleared.query.farm), undefined)
    assert.deepEqual(cleared.query, { farm: null })
  }
})
