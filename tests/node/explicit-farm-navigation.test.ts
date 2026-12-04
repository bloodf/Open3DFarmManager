import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  farmNavigationLocation,
  resolveFarmScope,
} from '../../apps/farm/app/utils/farm-scope.ts'

const A = { farmId: 'farm-a' }
const B = { farmId: 'farm-b' }

/** What the destination route reads from the link's query string. */
function followedFarm(query: Record<string, string>) {
  const values = new URLSearchParams(
    new URLSearchParams(query).toString(),
  ).getAll('farm')
  return values.length > 1 ? values : values[0]
}

/** Follow a shell link the way the layout builds it from the current route. */
function follow(
  requested: unknown,
  farms: readonly (typeof A)[],
  query?: Record<string, string>,
) {
  const location = farmNavigationLocation(
    '/farm',
    requested,
    resolveFarmScope(farms, requested)?.farmId,
    query,
  )
  return { location, farm: followedFarm(location.query) }
}

const unselected: [string, unknown][] = [
  ['empty', ''],
  ['bare key', null],
  ['repeated', [A.farmId, A.farmId]],
  ['repeated with different farms', [A.farmId, B.farmId]],
  ['repeated bare key', [null, null]],
  ['single-item list', [A.farmId]],
  ['empty list', []],
  ['number', 1],
  ['object', { farmId: A.farmId }],
  ['unknown farm', 'farm-unknown'],
  ['invalid text', ' farm-a '],
]

for (const [name, requested] of unselected) {
  test(`an explicit ${name} scope stays unselected after navigation`, () => {
    let current = requested
    // Two hops: the state must survive the link built on the destination too.
    for (let hop = 0; hop < 2; hop++) {
      const { location, farm } = follow(current, [A])
      assert.ok(Object.hasOwn(location.query, 'farm'))
      assert.equal(resolveFarmScope([A], farm), undefined)
      // The router receives the location object itself, not only the href.
      assert.equal(resolveFarmScope([A], location.query.farm), undefined)
      current = farm
    }
  })
}

test('an unknown farm id is kept as requested, never swapped for a membership', () => {
  assert.equal(follow('farm-unknown', [A]).farm, 'farm-unknown')
})

test('a valid explicit selection persists across navigation', () => {
  const first = follow(B.farmId, [A, B])
  assert.deepEqual(first.location, {
    path: '/farm',
    query: { farm: B.farmId },
  })
  assert.equal(resolveFarmScope([A, B], follow(first.farm, [A, B]).farm), B)
})

test('an explicit selection persists before memberships have loaded', () => {
  assert.equal(follow(A.farmId, []).farm, A.farmId)
})

test('a truly absent scope still selects the sole membership', () => {
  const { location, farm } = follow(undefined, [A])
  assert.deepEqual(location, { path: '/farm', query: { farm: A.farmId } })
  assert.equal(resolveFarmScope([A], farm), A)
})

test('an absent scope without one membership stays absent', () => {
  for (const farms of [[], [A, B]]) {
    const { location, farm } = follow(undefined, farms)
    assert.deepEqual(location, { path: '/farm', query: {} })
    assert.equal(farm, undefined)
  }
})

test('unrelated fields survive and a caller cannot override the farm context', () => {
  const query = Object.freeze({ q: 'Lote 1', farm: B.farmId })
  const cases: [unknown, string | undefined, Record<string, string>][] = [
    [A.farmId, A.farmId, { q: 'Lote 1', farm: A.farmId }],
    [undefined, A.farmId, { q: 'Lote 1', farm: A.farmId }],
    [undefined, undefined, { q: 'Lote 1' }],
    ['', undefined, { q: 'Lote 1', farm: '' }],
    [[A.farmId, B.farmId], undefined, { q: 'Lote 1', farm: '' }],
    [null, undefined, { q: 'Lote 1', farm: '' }],
  ]
  for (const [requested, implicit, expected] of cases)
    assert.deepEqual(
      farmNavigationLocation('/bobinas', requested, implicit, query),
      { path: '/bobinas', query: expected },
    )
  assert.deepEqual(query, { q: 'Lote 1', farm: B.farmId })
})

test('the shell layout builds every scoped link with this helper', async () => {
  const layout = await readFile(
    new URL('../../apps/farm/app/layouts/default.vue', import.meta.url),
    'utf8',
  )
  assert.match(
    layout,
    /const scopedLink = [^\n]*\n\s*farmNavigationLocation\(\s*path,\s*route\.query\.farm,\s*selectedFarmId\.value,\s*query,?\s*\)/,
  )
  assert.match(
    layout,
    /new URLSearchParams\(\s*scopedLink\(path, query\)\.query,?\s*\)/,
  )
  assert.doesNotMatch(layout, /navigationFarmId/)
})
