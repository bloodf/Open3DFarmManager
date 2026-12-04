import { describe, expect, it, vi } from 'vitest'
import { checkCompatibility } from '../../packages/shared/src/print-file/compatibility.ts'
import {
  fromGcodeMetadata,
  parseGcodeMetadataText,
  PrintFileMetadata,
  readLibraryGcodeMetadata,
} from '../../packages/shared/src/print-file/metadata.ts'
import {
  MAX_THUMBNAIL_BYTES,
  PrintFileMetadata as GcodeMetadata,
} from '../../packages/shared/src/print-file/schema.ts'

const profile = { model: 'Test', nozzleDiameters: [0.4] }

/** A PNG signature and IHDR dimensions padded to exactly `bytes` bytes. */
function png(bytes: number, width = 32, height = 32): string {
  const data = Buffer.alloc(bytes)
  data.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  data.writeUInt32BE(width, 16)
  data.writeUInt32BE(height, 20)
  return data.toString('base64')
}

function thumbnailBlock(data: string): string {
  const lines = data.match(/.{1,76}/g)!.map((line) => `; ${line}`)
  return [
    `; thumbnail begin 32x32 ${data.length}`,
    ...lines,
    '; thumbnail end',
    '',
  ].join('\n')
}

describe('print metadata projection: valid values', () => {
  it('passes every reported field through to the library shape', () => {
    const data = png(64)
    const result = fromGcodeMetadata(
      GcodeMetadata.parse({
        slicer: { name: 'OrcaSlicer', version: '2.1.0' },
        printerModel: 'Test',
        printerProfile: 'Test 0.4',
        printProfile: 'Standard',
        tools: [
          {
            index: 0,
            nozzleDiameterMm: 0.4,
            filamentType: 'PLA',
            colour: '#AABBCCDD',
            grams: 12.5,
            filamentProfile: 'Generic PLA',
          },
        ],
        layerHeightMm: 0.2,
        firstLayerHeightMm: 0.25,
        objectCount: 3,
        bedSizeMm: { x: 220, y: 250 },
        estimatedTimeSeconds: 90,
        totalLayers: 120,
        thumbnail: {
          format: 'jpg',
          width: 32,
          height: 32,
          sizeBytes: 64,
          dataBase64: data,
        },
      }),
    )
    expect(result).toStrictEqual({
      slicer: 'OrcaSlicer',
      slicerVersion: '2.1.0',
      printerModel: 'Test',
      printerProfile: 'Test 0.4',
      printProfile: 'Standard',
      filamentProfile: 'Generic PLA',
      tools: [
        {
          nozzleDiameter: 0.4,
          filamentType: 'PLA',
          filamentColour: '#aabbccdd',
          filamentGrams: 12.5,
        },
      ],
      layerHeight: 0.2,
      firstLayerHeight: 0.25,
      objectCount: 3,
      bedSize: [220, 250],
      estimatedTimeSeconds: 90,
      totalLayers: 120,
      thumbnail: { mimeType: 'image/jpeg', data },
    })
    expect(PrintFileMetadata.parse(result)).toStrictEqual(result)
  })

  it('keeps reported zeroes instead of treating them as absent', () => {
    const result = fromGcodeMetadata(
      GcodeMetadata.parse({
        tools: [{ index: 0, grams: 0 }],
        objectCount: 0,
        estimatedTimeSeconds: 0,
        totalLayers: 0,
      }),
    )
    expect(result).toStrictEqual({
      tools: [{ filamentGrams: 0 }],
      objectCount: 0,
      estimatedTimeSeconds: 0,
      totalLayers: 0,
    })
    expect(PrintFileMetadata.parse(result)).toStrictEqual(result)
  })
})

describe('print metadata projection: absent and invalid values', () => {
  it('adds no keys for an empty result, so compatibility stays unproven', () => {
    const result = fromGcodeMetadata(GcodeMetadata.parse({}))
    expect(result).toStrictEqual({})
    const verdict = checkCompatibility(result, profile, [])
    expect(verdict.level).toBe('warn')
    expect(verdict.reasons.map((reason) => reason.level)).toEqual([
      'warn',
      'warn',
    ])
  })

  it.each([
    ['negative', '-1'],
    ['non-numeric', 'abc'],
    ['not a number', 'NaN'],
    ['infinite', 'Infinity'],
    ['out of range', '999999999999'],
    ['empty', ''],
  ])('omits %s numeric G-code fields', (_label, value) => {
    const text = [
      'nozzle_diameter',
      'filament_used_g',
      'layer_height',
      'first_layer_height',
      'total_layer_count',
      'estimated_printing_time',
    ]
      .map((key) => `; ${key} = ${value}`)
      .join('\n')
    expect(parseGcodeMetadataText(text)).toStrictEqual({})
  })

  it('does not invent a first layer height from a percentage alone', () => {
    expect(parseGcodeMetadataText('; first_layer_height = 150%')).toStrictEqual(
      {},
    )
  })

  it.each([
    { layerHeight: 0 },
    { layerHeight: Number.NaN },
    { firstLayerHeight: -0.2 },
    { objectCount: 1.5 },
    { objectCount: -1 },
    { totalLayers: -1 },
    { estimatedTimeSeconds: -1 },
    { estimatedTimeSeconds: Number.POSITIVE_INFINITY },
    { bedSize: [Number.NaN, 220] },
    { tools: [{ nozzleDiameter: 0 }] },
    { tools: [{ filamentGrams: -1 }] },
    { thumbnail: { mimeType: 'image/svg+xml', data: 'AAAA' } },
  ])('rejects invalid stored metadata %o', (value) => {
    expect(PrintFileMetadata.safeParse(value).success).toBe(false)
  })

  it('leaves unreported tool slots empty rather than copying a neighbour', () => {
    const result = fromGcodeMetadata(
      GcodeMetadata.parse({
        printerModel: 'Test',
        tools: [{ index: 1, nozzleDiameterMm: 0.4, filamentType: 'PLA' }],
      }),
    )
    expect(result.tools).toStrictEqual([
      {},
      { nozzleDiameter: 0.4, filamentType: 'PLA' },
    ])
    const verdict = checkCompatibility(
      result,
      { model: 'Test', nozzleDiameters: [0.4, 0.4] },
      [],
    )
    expect(verdict.level).toBe('warn')
    expect(verdict.reasons).toHaveLength(2)
    expect(
      verdict.reasons.every((reason) =>
        reason.message.endsWith('ferramenta 1.'),
      ),
    ).toBe(true)
  })

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'returns nothing and reads nothing for a source of size %s',
    async (size) => {
      const read = vi.fn()
      await expect(
        readLibraryGcodeMetadata({ size, read }),
      ).resolves.toStrictEqual({})
      expect(read).not.toHaveBeenCalled()
    },
  )

  it('returns nothing when the source cannot be read', async () => {
    await expect(
      readLibraryGcodeMetadata({
        size: 10,
        read: () => Promise.reject(new Error('unavailable')),
      }),
    ).resolves.toStrictEqual({})
  })
})

describe('print metadata projection: thumbnail bounds', () => {
  it('keeps a thumbnail of exactly the byte limit unchanged', () => {
    const data = png(MAX_THUMBNAIL_BYTES)
    expect(parseGcodeMetadataText(thumbnailBlock(data))).toStrictEqual({
      thumbnail: { mimeType: 'image/png', data },
    })
  })

  it('drops a thumbnail one byte over the limit and keeps other fields', () => {
    const data = png(MAX_THUMBNAIL_BYTES + 1)
    expect(
      parseGcodeMetadataText(
        `${thumbnailBlock(data)}; total_layer_count = 7\n`,
      ),
    ).toStrictEqual({ totalLayers: 7 })
  })

  it.each([
    [0, 32],
    [32, 0],
    [16385, 32],
    [32, 16385],
  ])('drops a PNG declaring %s x %s pixels', (width, height) => {
    expect(
      parseGcodeMetadataText(thumbnailBlock(png(64, width, height))),
    ).toStrictEqual({})
  })

  it('drops a truncated thumbnail block', () => {
    const block = thumbnailBlock(png(64)).replace('; thumbnail end\n', '')
    expect(parseGcodeMetadataText(block)).toStrictEqual({})
  })
})
