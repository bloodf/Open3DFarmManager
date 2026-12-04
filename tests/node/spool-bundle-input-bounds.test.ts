import assert from 'node:assert/strict'
import test from 'node:test'
import {
  LIMITS,
  normalizeBundle,
  type ImportBundle,
} from '../../apps/farm/server/utils/spool-library-import/bundle.ts'

const vendor = (id: unknown, name = 'Vendor') => ({ id, name })
const filament = (id: unknown, more: Record<string, unknown> = {}) => ({
  id,
  density: 1.24,
  diameter: 1.75,
  ...more,
})
const spool = (id: unknown, more: Record<string, unknown> = {}) => ({
  id,
  filament_id: 1,
  ...more,
})

function accepted(input: unknown): ImportBundle {
  const result = normalizeBundle(input)
  assert.ok(result.ok, JSON.stringify(result))
  return result.bundle
}

/** A refusal carries problems and no records, so nothing can reach storage. */
function refusedPaths(input: unknown): string[] {
  const result = normalizeBundle(input)
  assert.equal(result.ok, false, 'expected a refusal')
  assert.equal('bundle' in result, false)
  return result.ok ? [] : result.problems.map((p) => p.path)
}

const ids = (records: { upstreamId: string }[]) =>
  records.map((r) => r.upstreamId)

test('a non-object entry in any record list is refused, never skipped', () => {
  for (const bad of [null, 'text', 7, true, []]) {
    assert.deepEqual(refusedPaths({ vendors: [vendor(1), bad] }), [
      'vendors[1]',
    ])
    assert.deepEqual(refusedPaths({ filaments: [bad, filament(1)] }), [
      'filaments[0]',
    ])
    assert.deepEqual(refusedPaths({ spools: [spool(1), bad] }), ['spools[1]'])
  }
})

test('spellings of one id are duplicates, never a dropped or doubled record', () => {
  for (const again of [1, '1', ' 1', '1 ']) {
    assert.deepEqual(
      refusedPaths({ vendors: [vendor(1, 'A'), vendor(again, 'B')] }),
      ['vendors[1].id'],
    )
    assert.deepEqual(
      refusedPaths({ filaments: [filament(1), filament(again)] }),
      ['filaments[1].id'],
    )
    assert.deepEqual(refusedPaths({ spools: [spool(1), spool(again)] }), [
      'spools[1].id',
    ])
  }
})

test('padded nested ids resolve to the same record as the explicit one', () => {
  const bundle = accepted({
    vendors: [vendor(2, 'Explicit vendor')],
    filaments: [filament(3, { name: 'Explicit', vendor: vendor(' 2 ') })],
    spools: [
      { id: 1, filament: filament(' 3', { vendor: vendor('2 ') }) },
      { id: 2, filament: filament('3') },
    ],
  })
  assert.deepEqual(ids(bundle.vendors), ['2'])
  assert.deepEqual(ids(bundle.filaments), ['3'])
  assert.equal(bundle.vendors[0]?.name, 'Explicit vendor')
  assert.equal(bundle.filaments[0]?.name, 'Explicit')
  assert.deepEqual(
    bundle.spools.map((s) => s.filamentUpstreamId),
    ['3', '3'],
  )
})

test('malformed record ids are refused without throwing', () => {
  // Valid JSON whose id cannot be converted to a primitive.
  const hostile: unknown = JSON.parse('{"toString":1,"valueOf":1}')
  for (const bad of [hostile, ['1'], {}, true, null, 0, -1, 1.5, '01', 'x']) {
    assert.deepEqual(refusedPaths({ vendors: [vendor(1), vendor(bad)] }), [
      'vendors[1].id',
    ])
    assert.deepEqual(
      refusedPaths({ filaments: [filament(1), filament(bad)] }),
      ['filaments[1].id'],
    )
    assert.ok(
      refusedPaths({
        filaments: [filament(1, { vendor: vendor(bad) })],
      }).includes('filaments[0].vendor.id'),
    )
    assert.ok(
      refusedPaths({ spools: [{ id: 1, filament: filament(bad) }] }).includes(
        'spools[0].filament.id',
      ),
    )
  }
})

test('a nested reference that is not an object is refused', () => {
  for (const bad of ['Acme', 2, false, ['2']]) {
    assert.deepEqual(
      refusedPaths({ filaments: [filament(1, { vendor: bad })] }),
      ['filaments[0].vendor'],
    )
    assert.deepEqual(refusedPaths({ spools: [spool(1, { filament: bad })] }), [
      'spools[0].filament',
    ])
  }
  // Absent in any of its spellings stays accepted.
  for (const empty of [undefined, null, '']) {
    const bundle = accepted({
      filaments: [filament(1, { vendor: empty })],
      spools: [spool(1, { filament: empty })],
    })
    assert.equal(bundle.filaments[0]?.vendorUpstreamId, null)
    assert.equal(bundle.spools[0]?.filamentUpstreamId, '1')
  }
})

test('nested and flat references must agree', () => {
  assert.deepEqual(
    refusedPaths({
      filaments: [filament(1, { vendor: vendor(2), vendor_id: 3 })],
    }),
    ['filaments[0].vendor_id'],
  )
  assert.deepEqual(
    refusedPaths({
      spools: [{ id: 1, filament: filament(2), filament_id: 3 }],
    }),
    ['spools[0].filament_id'],
  )
  assert.deepEqual(
    refusedPaths({
      filaments: [filament(1, { vendor: vendor(2), vendor_id: 'x' })],
    }),
    ['filaments[0].vendor_id'],
  )
  assert.deepEqual(
    refusedPaths({
      spools: [{ id: 1, filament: filament(2), filament_id: 'x' }],
    }),
    ['spools[0].filament_id'],
  )

  for (const flat of [undefined, null, '', 2, '2', ' 2 ']) {
    const bundle = accepted({
      filaments: [filament(1, { vendor: vendor(2), vendor_id: flat })],
      spools: [{ id: 1, filament: filament(1), filament_id: flat && 1 }],
    })
    assert.equal(bundle.filaments[0]?.vendorUpstreamId, '2')
    assert.equal(bundle.spools[0]?.filamentUpstreamId, '1')
  }
})

test('flat references to records outside the bundle are kept for the store to resolve', () => {
  const bundle = accepted({
    filaments: [filament(1, { vendor_id: 99 })],
    spools: [spool(1, { filament_id: '98' })],
  })
  assert.equal(bundle.filaments[0]?.vendorUpstreamId, '99')
  assert.equal(bundle.spools[0]?.filamentUpstreamId, '98')
})

test('a spool without a usable filament reference is refused', () => {
  for (const bad of [undefined, null, '', 0, 'x'])
    assert.deepEqual(
      refusedPaths({ spools: [spool(1, { filament_id: bad })] }),
      ['spools[0].filament_id'],
    )
})

test('record ids are bounded to 15 digits', () => {
  const largest = '9'.repeat(15)
  assert.deepEqual(ids(accepted({ vendors: [vendor(largest)] }).vendors), [
    largest,
  ])
  assert.deepEqual(refusedPaths({ vendors: [vendor('1' + '0'.repeat(15))] }), [
    'vendors[0].id',
  ])
})

test('each list accepts its limit and refuses one more', () => {
  const many = <T>(n: number, make: (id: number) => T): T[] =>
    Array.from({ length: n }, (_, i) => make(i + 1))
  const field = (i: number) => ({
    key: `f${i}`,
    name: 'F',
    field_type: 'text',
  })
  const cases: [
    'vendors' | 'filaments' | 'spools',
    number,
    (id: number) => object,
  ][] = [
    ['vendors', LIMITS.vendors, (i) => vendor(i)],
    ['filaments', LIMITS.filaments, (i) => filament(i)],
    ['spools', LIMITS.spools, (i) => spool(i)],
  ]
  for (const [name, limit, make] of cases) {
    assert.equal(
      accepted({ [name]: many(limit, make) })[name].length,
      limit,
      name,
    )
    assert.deepEqual(refusedPaths({ [name]: many(limit + 1, make) }), [name])
  }
  assert.equal(
    accepted({ fields: { spool: many(LIMITS.fields, field) } }).fields.length,
    LIMITS.fields,
  )
  assert.deepEqual(
    refusedPaths({ fields: { spool: many(LIMITS.fields + 1, field) } }),
    ['fields.spool'],
  )
  const settings = (n: number) =>
    Object.fromEntries(many(n, (i) => [`s${i}`, i]))
  assert.equal(
    accepted({ settings: settings(LIMITS.settings) }).settings.length,
    LIMITS.settings,
  )
  assert.deepEqual(refusedPaths({ settings: settings(LIMITS.settings + 1) }), [
    'settings',
  ])
})

test('oversized extra and setting values are refused, not emptied', () => {
  const huge = 'x'.repeat(60_000)
  assert.deepEqual(
    refusedPaths({ spools: [spool(1, { extra: { note: huge } })] }),
    ['spools[0].extra'],
  )
  assert.deepEqual(refusedPaths({ settings: { note: huge } }), [
    'settings.note',
  ])
})

test('reported problems are capped with an explicit marker', () => {
  const paths = refusedPaths({ vendors: Array(50).fill(null) })
  assert.equal(paths.length, 21)
  assert.equal(paths.at(-1), '...')
})
