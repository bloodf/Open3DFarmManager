// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc.
import { describe, expect, it } from 'vitest'
import { normalizeCalculatorSliceMetadata } from '../../../packages/shared/src/orca-calculator/calculator-slice-metadata.ts'

describe('calculator slice metadata', () => {
  it('normalizes the upstream synthetic slice fixture without changing units or order', () => {
    expect(
      normalizeCalculatorSliceMetadata([
        {
          metadata: [
            { key: 'index', value: '1' },
            { key: 'prediction', value: '4180' },
            { key: 'weight', value: '18.59' },
          ],
          filaments: [
            {
              id: '1',
              type: 'PLA',
              color: '#FF0000',
              used_m: '5.00',
              used_g: '14.92',
            },
            {
              id: '2',
              type: 'PETG',
              color: '#00FF00',
              used_m: '1.20',
              used_g: '3.67',
            },
          ],
        },
        {
          metadata: [
            { key: 'index', value: '2' },
            { key: 'prediction', value: '600' },
          ],
          filaments: [
            {
              id: '1',
              type: 'PLA',
              color: '#FF0000',
              used_m: '0.40',
              used_g: '1.19',
            },
          ],
        },
      ]),
    ).toEqual({
      kind: 'success',
      plates: [
        {
          index: 0,
          source_index: 1,
          prediction: 4180,
          filaments: [
            { id: 1, used_g: 14.92, used_m: 5, type: 'PLA', color: '#FF0000' },
            {
              id: 2,
              used_g: 3.67,
              used_m: 1.2,
              type: 'PETG',
              color: '#00FF00',
            },
          ],
        },
        {
          index: 1,
          source_index: 2,
          prediction: 600,
          filaments: [
            { id: 1, used_g: 1.19, used_m: 0.4, type: 'PLA', color: '#FF0000' },
          ],
        },
      ],
    })
  })

  it('retains source identities when duplicate indices require file-order indices', () => {
    expect(
      normalizeCalculatorSliceMetadata([
        { metadata: [{ key: 'index', value: '2' }], filaments: [] },
        { metadata: [{ key: 'index', value: '2' }], filaments: [] },
        { metadata: [{ key: 'index', value: '1' }], filaments: [] },
      ]),
    ).toEqual({
      kind: 'success',
      plates: [
        { index: 0, source_index: 2, prediction: null, filaments: [] },
        { index: 1, source_index: 2, prediction: null, filaments: [] },
        { index: 2, source_index: 1, prediction: null, filaments: [] },
      ],
    })
  })

  it('preserves missing values and rounds predictions like the source', () => {
    expect(
      normalizeCalculatorSliceMetadata([
        {
          metadata: [
            { key: 'index', value: '0' },
            { key: 'prediction', value: '2.5' },
          ],
          filaments: [{}],
        },
        {
          metadata: [
            { key: 'index', value: '-4' },
            { key: 'prediction', value: '3.5' },
          ],
          filaments: [{ color: 'red' }],
        },
      ]),
    ).toEqual({
      kind: 'success',
      plates: [
        {
          index: 0,
          source_index: 1,
          prediction: 2,
          filaments: [
            { id: null, used_g: null, used_m: null, type: null, color: null },
          ],
        },
        {
          index: 1,
          source_index: 2,
          prediction: 4,
          filaments: [
            { id: null, used_g: null, used_m: null, type: null, color: null },
          ],
        },
      ],
    })
  })

  it('refuses malformed records instead of silently treating invalid usage as missing', () => {
    expect(
      normalizeCalculatorSliceMetadata([
        { metadata: [], filaments: [{ id: 'x', used_g: 'nan' }] },
      ]),
    ).toEqual({ kind: 'refused', reason: 'malformed-record' })
    expect(
      normalizeCalculatorSliceMetadata([
        { metadata: [], filaments: [{ used_g: '-3' }] },
      ]),
    ).toEqual({ kind: 'refused', reason: 'malformed-record' })
    expect(
      normalizeCalculatorSliceMetadata([{ metadata: 'bad', filaments: [] }]),
    ).toEqual({ kind: 'refused', reason: 'malformed-record' })
  })

  it('refuses oversized plate, filament and value records', () => {
    expect(
      normalizeCalculatorSliceMetadata(
        Array.from({ length: 257 }, () => ({ metadata: [], filaments: [] })),
      ),
    ).toEqual({ kind: 'refused', reason: 'limit-exceeded' })
    expect(
      normalizeCalculatorSliceMetadata([
        { metadata: [], filaments: Array.from({ length: 257 }, () => ({})) },
      ]),
    ).toEqual({ kind: 'refused', reason: 'limit-exceeded' })
    expect(
      normalizeCalculatorSliceMetadata([
        {
          metadata: [{ key: 'index', value: '1'.repeat(4097) }],
          filaments: [],
        },
      ]),
    ).toEqual({ kind: 'refused', reason: 'limit-exceeded' })
  })
})
