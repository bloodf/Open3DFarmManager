import test from 'node:test'
import assert from 'node:assert/strict'
import {
  distinctValues,
  EMPTY_FINDER_FILTERS,
  filterSpools,
  searchColor,
  type FinderFilters,
} from '../../apps/farm/app/components/spool-finder/finder-filter.ts'
import type {
  FilamentItem,
  SpoolItem,
} from '../../apps/farm/app/utils/spool-library-types.ts'

function spool(
  id: number,
  filament: Partial<FilamentItem> = {},
  rest: Partial<SpoolItem> = {},
): SpoolItem {
  return {
    id,
    registered: '2026-01-01T00:00:00Z',
    filament: {
      id,
      registered: '2026-01-01T00:00:00Z',
      density: 1.24,
      diameter: 1.75,
      extra: {},
      ...filament,
    },
    used_weight: 0,
    used_length: 0,
    archived: false,
    extra: {},
    ...rest,
  }
}

const ids = (spools: readonly SpoolItem[], patch: Partial<FinderFilters>) =>
  filterSpools(spools, { ...EMPTY_FINDER_FILTERS, ...patch }).map((s) => s.id)

const bare = spool(1)
const full = spool(
  2,
  {
    name: 'Azul Céu',
    material: 'PLA',
    vendor: {
      id: 1,
      registered: '2026-01-01T00:00:00Z',
      name: 'Fábrica Órion',
      extra: {},
    },
    article_number: 'AB-12X',
    color_hex: '1F4FE0',
  },
  { location: 'Estante Água', lot_nr: 'Lote-9Z', comment: 'Secar ANTES' },
)

test('an empty list stays empty under every filter', () => {
  assert.deepEqual(ids([], {}), [])
  assert.deepEqual(
    ids([], {
      text: 'pla',
      material: 'PLA',
      location: 'estante',
      withoutLocation: true,
      color: 'azul',
      includeArchived: true,
    }),
    [],
  )
  assert.deepEqual(distinctValues([]), [])
})

test('empty and blank filters keep spools without any metadata', () => {
  assert.deepEqual(ids([bare, full], {}), [1, 2])
  assert.deepEqual(
    ids([bare, full], {
      text: '  ',
      material: ' ',
      location: '\t',
      color: '   ',
    }),
    [1, 2],
  )
})

test('absent metadata excludes only from the filter that needs it', () => {
  assert.deepEqual(ids([bare, full], { material: 'pla' }), [2])
  assert.deepEqual(ids([bare, full], { location: 'estante' }), [2])
  assert.deepEqual(ids([bare, full], { color: 'azul' }), [2])
  assert.deepEqual(ids([bare, full], { color: 'céu' }), [2])
  assert.deepEqual(ids([bare, full], { withoutLocation: true }), [1])
  assert.deepEqual(ids([bare, full], { text: '#1' }), [1])
  for (const word of ['undefined', 'null'])
    assert.deepEqual(ids([bare, full], { text: word }), [])
})

test('null metadata is treated as absent', () => {
  const nulls = spool(
    3,
    {
      name: null,
      material: null,
      vendor: null,
      article_number: null,
      color_hex: null,
      multi_color_hexes: null,
    } as unknown as Partial<FilamentItem>,
    { location: null, lot_nr: null, comment: null } as unknown as SpoolItem,
  )
  assert.deepEqual(ids([nulls], {}), [3])
  assert.deepEqual(ids([nulls], { withoutLocation: true }), [3])
  assert.deepEqual(ids([nulls], { text: 'null' }), [])
  assert.deepEqual(ids([nulls], { material: 'PLA' }), [])
  assert.deepEqual(ids([nulls], { location: 'a' }), [])
  assert.deepEqual(ids([nulls], { color: 'preto' }), [])
  assert.deepEqual(ids([nulls], { color: 'fosco' }), [])
})

test('text search ignores case and accents in every searchable field', () => {
  for (const text of [
    'AZUL CEU',
    'pla',
    'fabrica orion',
    'ab-12x',
    'LOTE-9z',
    'secar antes',
    'estante agua',
    '  cÉu  ',
  ])
    assert.deepEqual(ids([bare, full], { text }), [2], text)
  assert.deepEqual(
    ids([full], {
      material: ' pLa ',
      location: 'ÁGUA',
      color: ' AzUl ',
    }),
    [2],
  )
})

test('a blank location counts as no location', () => {
  assert.deepEqual(
    ids([spool(4, {}, { location: '   ' }), full], { withoutLocation: true }),
    [4],
  )
  assert.deepEqual(distinctValues([undefined, '', '  ', 'b', 'a', 'b']), [
    'a',
    'b',
  ])
})

test('a colour term naming an object property does not throw', () => {
  const named = spool(5, { name: 'Constructor __proto__' })
  for (const term of ['constructor', 'Constructor', '__proto__']) {
    assert.equal(searchColor(term), null, term)
    // Not a colour: falls back to the filament name.
    assert.deepEqual(ids([bare, full, named], { color: term }), [5], term)
  }
})

test('a spool colour with an alpha channel matches by its RGB part', () => {
  const opaque = spool(6, { color_hex: '1F4FE0FF' })
  const translucent = spool(7, { color_hex: '1f4fe080' })
  const multi = spool(8, { multi_color_hexes: 'E02020FF,1F4FE0FF' })
  const all = [opaque, translucent, multi]
  assert.deepEqual(ids(all, { color: 'azul' }), [6, 7, 8])
  assert.deepEqual(ids(all, { color: '#1F4FE0' }), [6, 7, 8])
  assert.deepEqual(ids(all, { color: 'vermelho' }), [8])
  assert.deepEqual(ids(all, { color: 'verde' }), [])
})

test('malformed spool colours never match and never throw', () => {
  const broken = spool(9, {
    color_hex: 'NOT_HEX',
    multi_color_hexes: ',, 12345 ,1F4FE0F,1F4FE0FFF',
  })
  assert.deepEqual(ids([broken], {}), [9])
  assert.deepEqual(ids([broken], { color: 'azul' }), [])
})
