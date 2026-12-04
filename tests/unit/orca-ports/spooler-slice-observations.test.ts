// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { expect, test } from 'vitest'
import { parseSliceObservations } from '../../../packages/shared/src/orca-spooler/spooler-slice-observations.ts'

const xml = `<?xml version="1.0"?><config>
 <plate><metadata key="index" value="1"/><filament id="1" used_g="1.125" tray_info_idx="P&amp;Q" color="#aabbccff" type="PLA"/><filament id="2" used_g="nan"/></plate>
 <plate><metadata key="index" value="2"/><filament id="3" used_g="9.876" color="invalid"/></plate>
</config>`

test('observes the selected plate and its exact source fields', () => {
  expect(parseSliceObservations(xml, 'Metadata/plate_1.gcode')).toEqual({
    kind: 'observed',
    plateIndex: 1,
    plates: expect.any(Array),
    filaments: [
      { n: 1, grams: 1.12, preset: 'P&Q', colour: 'AABBCC', material: 'PLA' },
    ],
  })
  expect(parseSliceObservations(xml, 'plate_2')).toEqual({
    kind: 'observed',
    plateIndex: 2,
    plates: expect.any(Array),
    filaments: [{ n: 3, grams: 9.88, preset: '', colour: '', material: '' }],
  })
})

test('distinguishes missing rows and ambiguous identity, preserving source fallback', () => {
  expect(parseSliceObservations(xml)).toEqual({
    kind: 'unknown',
    reason: 'ambiguous-plate',
    plates: expect.any(Array),
  })
  expect(parseSliceObservations(xml, 'plate_9')).toEqual({
    kind: 'unknown',
    reason: 'ambiguous-plate',
    plates: expect.any(Array),
  })
  expect(
    parseSliceObservations(
      '<config><plate><filament id="1" used_g="2"/></plate></config>',
      'plate_9',
    ),
  ).toEqual({
    kind: 'observed',
    plateIndex: null,
    plates: expect.any(Array),
    filaments: [{ n: 1, grams: 2, preset: '', colour: '', material: '' }],
  })
  expect(
    parseSliceObservations(
      '<config><plate><filament id="0" used_g="2"/><filament id="1" used_g="inf"/><filament id="2" used_g="0"/></plate></config>',
    ),
  ).toEqual({
    kind: 'unknown',
    reason: 'no-filaments',
    plates: expect.any(Array),
  })
})

test('refuses malformed content and bounded input', () => {
  for (const input of [
    '',
    '<config><plate></config>',
    '<config a="1" a="2"/>',
    '<!DOCTYPE x><config/>',
    '<config>&bad;</config>',
    '<config><plate><plate/></plate></config>',
    '<config>\u0000</config>',
    '<config>\ud800</config>',
    '<config>&#0;</config>',
  ]) {
    expect(parseSliceObservations(input)).toEqual({
      kind: 'refused',
      reason: 'invalid-xml',
    })
  }
  expect(parseSliceObservations('x'.repeat(4 * 1024 * 1024 + 1))).toEqual({
    kind: 'refused',
    reason: 'limit-exceeded',
  })
  expect(parseSliceObservations('<a/>', 'x'.repeat(4097))).toEqual({
    kind: 'refused',
    reason: 'limit-exceeded',
  })
  expect(parseSliceObservations('<a>'.repeat(65) + '</a>'.repeat(65))).toEqual({
    kind: 'refused',
    reason: 'limit-exceeded',
  })
})

test('preserves reported values and unknown distinctions for excluded rows', () => {
  expect(
    parseSliceObservations(
      '<config><plate><metadata key="index" value="bad"/><filament id="1" used_g="0" color="oops"/><filament used_g="nan" type="PLA"/><filament id="3"/></plate></config>',
    ),
  ).toEqual({
    kind: 'unknown',
    reason: 'no-filaments',
    plates: [
      {
        index: { kind: 'invalid' },
        filaments: [
          {
            tool: { kind: 'known', value: 1 },
            grams: { kind: 'known', value: 0 },
            preset: { kind: 'missing' },
            colour: { kind: 'invalid' },
            material: { kind: 'missing' },
          },
          {
            tool: { kind: 'missing' },
            grams: { kind: 'invalid' },
            preset: { kind: 'missing' },
            colour: { kind: 'missing' },
            material: { kind: 'known', value: 'PLA' },
          },
          {
            tool: { kind: 'known', value: 3 },
            grams: { kind: 'missing' },
            preset: { kind: 'missing' },
            colour: { kind: 'missing' },
            material: { kind: 'missing' },
          },
        ],
      },
    ],
  })
})
