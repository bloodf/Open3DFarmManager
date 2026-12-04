/**
 * Positional merge of 3MF project tool fields onto plate G-code tools (#576).
 * Pure: no files, no network, no printer.
 */
import { describe, expect, it } from 'vitest'
import { mergeProjectTools } from '../../packages/shared/src/print-file/metadata.ts'

describe('mergeProjectTools', () => {
  it('returns undefined when neither side describes a tool', () => {
    expect(mergeProjectTools(undefined, { filaments: [] })).toBeUndefined()
    expect(mergeProjectTools([], { filaments: [] })).toBeUndefined()
    expect(
      mergeProjectTools(undefined, {
        nozzleDiameter: undefined,
        filaments: [],
      }),
    ).toBeUndefined()
  })

  it('keeps the G-code tools untouched when the project adds nothing', () => {
    const gcode = [
      { nozzleDiameter: 0.4, filamentType: 'PLA', filamentGrams: 12 },
      { nozzleDiameter: 0.6 },
    ]
    expect(mergeProjectTools(gcode, { filaments: [] })).toEqual(gcode)
  })

  it('does not mutate the G-code tools it merges onto', () => {
    const gcode = [{ nozzleDiameter: 0.4, filamentType: 'PLA' }]
    mergeProjectTools(gcode, {
      nozzleDiameter: 0.6,
      filaments: [{ filamentType: 'PETG' }],
    })
    expect(gcode).toEqual([{ nozzleDiameter: 0.4, filamentType: 'PLA' }])
  })

  it('keeps G-code fields the project leaves undefined, per index', () => {
    expect(
      mergeProjectTools(
        [
          {
            nozzleDiameter: 0.4,
            filamentType: 'PLA',
            filamentColour: '#ff0000',
            filamentGrams: 10,
          },
          { filamentType: 'PETG', filamentGrams: 3 },
        ],
        {
          nozzleDiameter: undefined,
          filaments: [
            { filamentColour: '#00ff00' },
            {
              filamentType: undefined,
              filamentColour: undefined,
              filamentGrams: undefined,
            },
          ],
        },
      ),
    ).toEqual([
      {
        nozzleDiameter: 0.4,
        filamentType: 'PLA',
        filamentColour: '#00ff00',
        filamentGrams: 10,
      },
      { filamentType: 'PETG', filamentGrams: 3 },
    ])
  })

  it('overrides with defined project nozzle, material, colour and grams', () => {
    expect(
      mergeProjectTools(
        [
          {
            nozzleDiameter: 0.4,
            filamentType: 'PLA',
            filamentColour: '#ff0000',
            filamentGrams: 10,
          },
        ],
        {
          nozzleDiameter: 0.6,
          filaments: [
            {
              filamentType: 'PETG',
              filamentColour: '#0000ff',
              filamentGrams: 7.5,
            },
          ],
        },
      ),
    ).toEqual([
      {
        nozzleDiameter: 0.6,
        filamentType: 'PETG',
        filamentColour: '#0000ff',
        filamentGrams: 7.5,
      },
    ])
  })

  it('treats an explicit zero as defined and overrides the G-code value', () => {
    expect(
      mergeProjectTools([{ filamentType: 'PLA', filamentGrams: 12 }], {
        filaments: [{ filamentGrams: 0 }],
      }),
    ).toEqual([{ filamentType: 'PLA', filamentGrams: 0 }])
  })

  it('keeps a G-code zero when the project grams are undefined', () => {
    expect(
      mergeProjectTools([{ filamentGrams: 0 }], {
        filaments: [{ filamentGrams: undefined }],
      }),
    ).toEqual([{ filamentGrams: 0 }])
  })

  it('applies the project nozzle to every project filament slot', () => {
    expect(
      mergeProjectTools([{ nozzleDiameter: 0.4 }, { nozzleDiameter: 0.4 }], {
        nozzleDiameter: 0.6,
        filaments: [{ filamentType: 'PLA' }, { filamentType: 'PETG' }],
      }),
    ).toEqual([
      { nozzleDiameter: 0.6, filamentType: 'PLA' },
      { nozzleDiameter: 0.6, filamentType: 'PETG' },
    ])
  })

  it('takes the length of the longer list when the project has more slots', () => {
    expect(
      mergeProjectTools([{ nozzleDiameter: 0.4, filamentGrams: 5 }], {
        filaments: [
          { filamentType: 'PLA' },
          { filamentType: 'PETG', filamentColour: '#ffffff' },
          {},
        ],
      }),
    ).toEqual([
      { nozzleDiameter: 0.4, filamentGrams: 5, filamentType: 'PLA' },
      { filamentType: 'PETG', filamentColour: '#ffffff' },
      {},
    ])
  })

  it('takes the length of the longer list when the G-code has more tools', () => {
    expect(
      mergeProjectTools(
        [
          { nozzleDiameter: 0.4, filamentType: 'PLA' },
          { nozzleDiameter: 0.4, filamentType: 'TPU' },
          { nozzleDiameter: 0.6 },
        ],
        { filaments: [{ filamentColour: '#123456' }] },
      ),
    ).toEqual([
      { nozzleDiameter: 0.4, filamentType: 'PLA', filamentColour: '#123456' },
      { nozzleDiameter: 0.4, filamentType: 'TPU' },
      { nozzleDiameter: 0.6 },
    ])
  })

  it('keeps an empty G-code hole positional instead of compacting it', () => {
    expect(
      mergeProjectTools([{}, { filamentType: 'PETG' }], {
        filaments: [{ filamentType: 'PLA' }],
      }),
    ).toEqual([{ filamentType: 'PLA' }, { filamentType: 'PETG' }])
  })

  it('merges a nozzle-only project into index 0 alone', () => {
    expect(
      mergeProjectTools(
        [
          { nozzleDiameter: 0.4, filamentType: 'PLA', filamentGrams: 2 },
          { nozzleDiameter: 0.4, filamentType: 'PETG' },
        ],
        { nozzleDiameter: 0.6, filaments: [] },
      ),
    ).toEqual([
      { nozzleDiameter: 0.6, filamentType: 'PLA', filamentGrams: 2 },
      { nozzleDiameter: 0.4, filamentType: 'PETG' },
    ])
    expect(
      mergeProjectTools(undefined, { nozzleDiameter: 0.6, filaments: [] }),
    ).toEqual([{ nozzleDiameter: 0.6 }])
  })

  it('never matches or reorders by material or colour', () => {
    // The G-code PETG sits at index 1; the project PETG at index 0 does not
    // move it, and no field crosses indexes.
    expect(
      mergeProjectTools(
        [
          { filamentType: 'PLA', filamentColour: '#ff0000' },
          { filamentType: 'PETG', filamentColour: '#00ff00' },
        ],
        {
          filaments: [
            { filamentType: 'PETG', filamentColour: '#00ff00' },
            { filamentType: undefined, filamentColour: undefined },
          ],
        },
      ),
    ).toEqual([
      { filamentType: 'PETG', filamentColour: '#00ff00' },
      { filamentType: 'PETG', filamentColour: '#00ff00' },
    ])
  })
})
