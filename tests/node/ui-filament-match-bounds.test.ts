// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  matchFilament,
  normalizeColour,
  slotPaint,
  type FilamentRequirement,
  type FilamentSlot,
} from '../../apps/farm/app/utils/filament-match.ts'

const required: FilamentRequirement = { type: 'PLA', colour: '#ff0000' }
const loaded: FilamentSlot = { materialType: 'PLA', colorHex: 'FF0000FF' }

/** Values the types forbid but untrusted file or printer data could carry. */
const MALFORMED: [string, unknown][] = [
  ['null', null],
  ['zero', 0],
  ['number', 123456],
  ['NaN', Number.NaN],
  ['boolean', true],
  ['bigint', 123456n],
  ['symbol', Symbol('PLA')],
  ['array of material', ['PLA']],
  ['array of colour', ['FF0000FF']],
  ['plain object', {}],
  ['null-prototype object', Object.create(null)],
  ['object posing as text', { toString: () => 'FF0000FF' }],
  [
    'object that throws when read as text',
    {
      toString: () => {
        throw new Error('read')
      },
    },
  ],
]
const asText = (value: unknown) => value as string

const PROTOTYPE_NAMES = [
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
]

test('a material that is not text on either side is unknown, never a match', () => {
  for (const [name, value] of MALFORMED) {
    const fromFile = matchFilament({ ...required, type: asText(value) }, loaded)
    assert.deepEqual(
      fromFile,
      {
        kind: 'material-unknown',
        tone: 'unknown',
        text: 'O arquivo não informa o material: não dá para conferir.',
      },
      `file: ${name}`,
    )
    const fromSlot = matchFilament(required, {
      ...loaded,
      materialType: asText(value),
    })
    assert.deepEqual(
      fromSlot,
      {
        kind: 'material-unknown',
        tone: 'unknown',
        text: 'O slot não informa o material: não dá para conferir.',
      },
      `slot: ${name}`,
    )
  }
})

test('the same malformed material on both sides is still not a match', () => {
  for (const [name, value] of MALFORMED) {
    const result = matchFilament(
      { ...required, type: asText(value) },
      { ...loaded, materialType: asText(value) },
    )
    assert.equal(result.kind, 'material-unknown', name)
    assert.equal(result.tone, 'unknown', name)
  }
})

test('a missing or blank material is unknown even when colours are equal', () => {
  for (const type of [undefined, '', '   ', '\t\n']) {
    assert.equal(
      matchFilament({ ...required, type }, loaded).kind,
      'material-unknown',
    )
    assert.equal(
      matchFilament(required, { ...loaded, materialType: type }).kind,
      'material-unknown',
    )
  }
  assert.equal(matchFilament({}, {}).kind, 'material-unknown')
  assert.equal(matchFilament(required, undefined).kind, 'no-slot')
})

test('only case and outer spaces are ignored when materials are compared', () => {
  assert.equal(
    matchFilament(required, { ...loaded, materialType: ' pla ' }).kind,
    'match',
  )
  for (const materialType of ['PLA+', 'PLA-CF', 'PL', 'P LA', 'PLA PLA'])
    assert.equal(
      matchFilament(required, { ...loaded, materialType }).kind,
      'material-differs',
      materialType,
    )
})

test('prototype-shaped materials are plain text and match only themselves', () => {
  for (const name of PROTOTYPE_NAMES) {
    assert.equal(
      matchFilament(required, { ...loaded, materialType: name }).kind,
      'material-differs',
      name,
    )
    assert.equal(
      matchFilament({ ...required, type: name }, loaded).kind,
      'material-differs',
      name,
    )
    assert.equal(
      matchFilament(
        { ...required, type: name },
        { ...loaded, materialType: name },
      ).kind,
      'match',
      name,
    )
  }
  assert.equal(
    matchFilament(
      { ...required, type: '__proto__' },
      { ...loaded, materialType: 'constructor' },
    ).kind,
    'material-differs',
  )
})

test('a colour that is not text is never read or painted as a colour', () => {
  for (const [name, value] of MALFORMED) {
    assert.equal(normalizeColour(asText(value)), undefined, name)
    assert.equal(slotPaint(asText(value)), undefined, name)
    for (const result of [
      matchFilament({ ...required, colour: asText(value) }, loaded),
      matchFilament(required, { ...loaded, colorHex: asText(value) }),
    ]) {
      assert.equal(result.kind, 'colour-unknown', name)
      assert.equal(result.tone, 'unknown', name)
    }
  }
})

test('only exactly six or eight hex digits are a colour', () => {
  assert.equal(normalizeColour('#A1b2C3'), 'a1b2c3')
  assert.equal(normalizeColour('A1b2C3'), 'a1b2c3')
  assert.equal(normalizeColour('A1b2C300'), 'a1b2c3')
  assert.equal(normalizeColour('#ff0000ff'), 'ff0000')
  assert.equal(normalizeColour(' ff0000'), 'ff0000')
  assert.equal(normalizeColour('ff0000\n'), 'ff0000')
  assert.equal(slotPaint('A1b2C3FF'), '#a1b2c3')
  for (const value of [
    '',
    '#',
    'fff',
    'ff000',
    'ff00000',
    'ff0000fff',
    '##ff0000',
    '0xff0000',
    'gg0000',
    ...PROTOTYPE_NAMES,
  ]) {
    assert.equal(normalizeColour(value), undefined, JSON.stringify(value))
    assert.equal(slotPaint(value), undefined, JSON.stringify(value))
  }
})
