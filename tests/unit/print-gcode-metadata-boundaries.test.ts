import { describe, expect, test } from 'vitest'
import {
  GCODE_HEAD_BYTES,
  GCODE_TAIL_BYTES,
  parseGcodeMetadata,
  readGcodeMetadata,
} from '../../packages/shared/src/print-file/gcode-meta.ts'

const WINDOWS = GCODE_HEAD_BYTES + GCODE_TAIL_BYTES

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

/** In-memory source that records every requested range. */
function recording(data: Uint8Array, size = data.length) {
  const reads: [number, number][] = []
  return {
    reads,
    size,
    async read(offset: number, length: number) {
      reads.push([offset, length])
      return data.subarray(offset, offset + length)
    },
  }
}

/** A payload that passes the JPEG signature check; no real image is needed. */
const JPG = btoa('\xff\xd8\xff' + '\0'.repeat(16))

describe('source read boundaries', () => {
  test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])(
    'size %s is never read',
    async (size) => {
      const source = recording(bytes('; layer_height = 0.2\n'), size)
      expect(await readGcodeMetadata(source)).toEqual({ tools: [] })
      expect(source.reads).toEqual([])
    },
  )

  test('reads once up to both windows, then exactly head and tail', async () => {
    const whole = recording(new Uint8Array(WINDOWS).fill(10))
    await readGcodeMetadata(whole)
    expect(whole.reads).toEqual([[0, WINDOWS]])

    const split = recording(new Uint8Array(WINDOWS + 1).fill(10))
    await readGcodeMetadata(split)
    expect(split.reads).toEqual([
      [0, GCODE_HEAD_BYTES],
      [GCODE_HEAD_BYTES + 1, GCODE_TAIL_BYTES],
    ])
  })

  test('a complete last line without a newline is kept', async () => {
    const source = recording(bytes('; layer_height = 0.25'))
    expect((await readGcodeMetadata(source)).layerHeightMm).toBe(0.25)
  })

  test('a short read of a small file drops the cut-off line', async () => {
    const data = bytes('; printer_model = Test\n; layer_height = 0.2')
    // The source announced one byte more ("0.25") than it could deliver.
    const meta = await readGcodeMetadata(recording(data, data.length + 1))
    expect(meta).toEqual({ printerModel: 'Test', tools: [] })
  })

  test('a short tail read drops the cut-off line', async () => {
    const data = new Uint8Array(WINDOWS * 2).fill(10)
    const footer = bytes('; printer_model = Test\n; total_layer_count = 1')
    data.set(footer, data.length - footer.length)
    const meta = await readGcodeMetadata(recording(data, data.length + 1))
    expect(meta).toEqual({ printerModel: 'Test', tools: [] })
  })

  test('a short read without any complete line yields nothing', async () => {
    const data = bytes('; layer_height = 0.2')
    const meta = await readGcodeMetadata(recording(data, data.length + 1))
    expect(meta).toEqual({ tools: [] })
  })
})

describe('thumbnail cut by the head window', () => {
  const head = `; thumbnail begin 8x8 ${JPG.length}\n; ${JPG}\n`

  test('is still read when the block is complete', () => {
    expect(parseGcodeMetadata(head + '; thumbnail end\n').thumbnail).toEqual({
      format: 'jpg',
      width: 8,
      height: 8,
      sizeBytes: 19,
      dataBase64: JPG,
    })
  })

  test('does not swallow the footer comments', () => {
    const meta = parseGcodeMetadata(
      head + '; cut',
      'cut\n; printer_model = Test\n; layer_height = 0.2\n',
    )
    expect(meta).toEqual({
      printerModel: 'Test',
      layerHeightMm: 0.2,
      tools: [],
    })
  })

  test('is not completed by an end marker from the tail', () => {
    const meta = parseGcodeMetadata(head + '; cut', 'cut\n; thumbnail end\n')
    expect(meta.thumbnail).toBeUndefined()
  })
})

describe('bed outline', () => {
  const outline = (points: [number, number][]) =>
    `; bed_shape = ${points.map(([x, y]) => `${x}x${y}`).join(',')}\n`

  test('covers every point of a long outline, not only the first ones', () => {
    const points: [number, number][] = Array.from({ length: 64 }, (_, i) => [
      i,
      i % 2,
    ])
    points.push([220, 0], [220, 210], [0, 210])
    expect(parseGcodeMetadata(outline(points)).bedSizeMm).toEqual({
      x: 220,
      y: 210,
    })
  })

  test('is omitted when any point is malformed, even a late one', () => {
    const points = Array.from({ length: 70 }, (_, i) => `${i}x${i}`)
    const line = `; bed_shape = ${points.join(',')},220x\n`
    expect(parseGcodeMetadata(line).bedSizeMm).toBeUndefined()
  })

  test.each([
    '0x0,Infinityx10',
    '0x0,NaNx10',
    '0x0,1e999x10',
    `0x0,${'9'.repeat(400)}x10`,
    '0x0,220x',
    '0x0,220x220,',
    '220x220',
    '0x0,220x0',
  ])('is not fabricated from %s', (value) => {
    expect(
      parseGcodeMetadata(`; bed_shape = ${value}\n`).bedSizeMm,
    ).toBeUndefined()
  })

  test('is never inferred from moves, object outlines or model extents', () => {
    const meta = parseGcodeMetadata(
      [
        ';MINX:0',
        ';MINY:0',
        ';MAXX:100',
        ';MAXY:100',
        'EXCLUDE_OBJECT_DEFINE NAME=a POLYGON=[[0,0],[50,50]]',
        'G1 X200 Y200',
      ].join('\n'),
    )
    expect(meta).toEqual({ objectCount: 1, tools: [] })
  })
})

describe('estimated time', () => {
  const estimate = (value: string) =>
    parseGcodeMetadata(`; estimated printing time = ${value}\n`)
      .estimatedTimeSeconds

  test.each([
    ['1d 2h 3m 4s', 93_784],
    ['1d2h3m4s', 93_784],
    ['2H 30M', 9000],
    ['90.4', 90.4],
  ])('reads %s', (value, seconds) => {
    expect(estimate(value)).toBe(seconds)
  })

  test.each([
    '-1h',
    '1h -30m',
    '1h 30',
    '1,5h',
    '1e999s',
    '1h later',
    'Infinity',
    'NaN',
    `${'9'.repeat(400)}s`,
  ])('omits the malformed or truncated %s', (value) => {
    expect(estimate(value)).toBeUndefined()
  })
})

describe('nonfinite numbers', () => {
  test.each(['Infinity', '-Infinity', 'NaN', '1e999', '-1'])(
    '%s is omitted from every numeric field',
    (value) => {
      const meta = parseGcodeMetadata(
        [
          `; layer_height = ${value}`,
          `; first_layer_height = ${value}`,
          `; nozzle_diameter = ${value}`,
          `; filament_used_g = ${value}`,
          `; total_layer_count = ${value}`,
          '; printer_model = Test',
        ].join('\n'),
      )
      expect(meta).toEqual({ printerModel: 'Test', tools: [] })
    },
  )
})
