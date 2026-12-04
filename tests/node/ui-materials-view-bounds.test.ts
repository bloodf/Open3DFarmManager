// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { farmMaterialsView } from '../../apps/farm/app/utils/farm-materials-view.ts'

type Materials = NonNullable<Parameters<typeof farmMaterialsView>[0]>

function view(materials: Materials) {
  const rows = farmMaterialsView(materials)
  assert.ok(rows)
  return rows
}

const unknown = {
  material: 'Material desconhecido',
  color: undefined,
  colorLabel: 'Cor desconhecida',
  remaining: 'desconhecido',
  active: false,
}

test('a slot with no data between full slots borrows nothing from them', () => {
  const full = {
    materialType: 'PETG',
    colorHex: '00FF00FF',
    remainingPercent: 80,
    active: true,
  }
  const rows = view([
    { slot: 'ams:0:0', ...full },
    { slot: 'ams:0:1' },
    { slot: 'ams:0:2', ...full },
  ])

  assert.deepStrictEqual(rows[1], { slot: 'AMS 1, bandeja 2', ...unknown })
  assert.equal(rows.length, 3)
})

test('each partial reading fills only its own field', () => {
  const rows = view([
    { slot: 'ifs:0', materialType: 'ABS' },
    { slot: 'ifs:1', colorHex: '000000FF' },
    { slot: 'ifs:2', remainingPercent: 42 },
    { slot: 'ifs:3', active: true },
  ])

  assert.deepStrictEqual(rows, [
    { ...unknown, slot: 'Compartimento 1', material: 'ABS' },
    {
      ...unknown,
      slot: 'Compartimento 2',
      color: '#000000FF',
      colorLabel: 'Cor #000000FF',
    },
    {
      ...unknown,
      slot: 'Compartimento 3',
      remainingPercent: 42,
      remaining: '42%',
    },
    { ...unknown, slot: 'Compartimento 4', active: true },
  ])
})

test('empty text readings are reported as unknown', () => {
  assert.deepStrictEqual(
    view([{ slot: 'external', materialType: '', colorHex: '' }]),
    [{ slot: 'Bobina externa', ...unknown }],
  )
})

test('remaining amount is reported only as read, without rounding', () => {
  const rows = view([
    { slot: 'ams:0:0', remainingPercent: 0 },
    { slot: 'ams:0:1', remainingPercent: 0.4 },
    { slot: 'ams:0:2', remainingPercent: 99.6 },
    { slot: 'ams:0:3', remainingPercent: 100 },
    { slot: 'ams:1:0', remainingPercent: undefined },
  ])

  assert.deepStrictEqual(
    rows.map((row) => [row.remainingPercent, row.remaining]),
    [
      [0, '0%'],
      [0.4, '0.4%'],
      [99.6, '99.6%'],
      [100, '100%'],
      [undefined, 'desconhecido'],
    ],
  )
  assert.equal(Object.hasOwn(rows[4]!, 'remainingPercent'), false)
})

test('duplicate slot readings stay separate, ordered and unmerged', () => {
  const rows = view([
    { slot: 'ams:0:0', materialType: 'PLA', remainingPercent: 70 },
    { slot: 'ams:0:0', colorHex: 'FF0000FF', active: true },
  ])

  assert.deepStrictEqual(rows, [
    {
      ...unknown,
      slot: 'AMS 1, bandeja 1',
      material: 'PLA',
      remainingPercent: 70,
      remaining: '70%',
    },
    {
      ...unknown,
      slot: 'AMS 1, bandeja 1',
      color: '#FF0000FF',
      colorLabel: 'Cor #FF0000FF',
      active: true,
    },
  ])
})

test('materials of different units and holders keep their own slot', () => {
  const slots: [string, string][] = [
    ['external:254', 'Bobina externa 2'],
    ['ams:3:3', 'AMS 4, bandeja 4'],
    ['external', 'Bobina externa'],
    ['ams:128:0', 'AMS HT 1'],
    ['ams:135:0', 'AMS HT 8'],
    ['-1:0', 'Suporte 1'],
    ['0:0', 'ACE 1'],
    ['0:3', 'ACE 4'],
    ['ifs:3', 'Compartimento 4'],
  ]
  const rows = view(
    slots.map(([slot], index) => ({ slot, materialType: `M${index}` })),
  )

  assert.deepStrictEqual(
    rows.map((row) => [row.slot, row.material]),
    slots.map(([, label], index) => [label, `M${index}`]),
  )
})

test('an unrecognised tool or tray id is not renamed to a known slot', () => {
  const slots = [
    'tool0',
    'tool1',
    'extruder1',
    'ams:4:0',
    'ams:0:4',
    'ams:128:1',
    'ams:136:0',
    'ifs:4',
    '1:0',
    '0:4',
    'external:255',
  ]

  assert.deepStrictEqual(
    view(slots.map((slot) => ({ slot }))).map((row) => row.slot),
    slots,
  )
})

test('active state follows each reading and is never inferred', () => {
  assert.deepStrictEqual(
    view([{ slot: 'external', remainingPercent: 50 }]).map((row) => row.active),
    [false],
  )
  assert.deepStrictEqual(
    view([
      { slot: 'tool0', active: true },
      { slot: 'tool1', active: false },
      { slot: 'tool2' },
      { slot: 'tool3', active: true },
    ]).map((row) => row.active),
    [true, false, false, true],
  )
})

test('tag identity and filament specs attribute no spool or amount', () => {
  assert.deepStrictEqual(
    view([
      {
        slot: 'ams:0:0',
        rfid: { tag: 'synthetic-tag', sku: 'synthetic-sku' },
        filamentDiameterMm: 1.75,
        filamentDensityGramsPerCm3: 1.24,
      },
    ]),
    [{ slot: 'AMS 1, bandeja 1', ...unknown }],
  )
})

test('projecting leaves the printer readings untouched', () => {
  const materials: Materials = [
    { slot: 'ams:0:1', colorHex: 'ABCDEFFF', remainingPercent: 5 },
    { slot: 'ams:0:0' },
  ]
  const before = structuredClone(materials)

  view(materials)

  assert.deepStrictEqual(materials, before)
})
