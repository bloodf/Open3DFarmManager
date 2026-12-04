// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { expect, test } from 'vitest'
import { crc32 } from 'node:zlib'
import {
  bufferSource,
  ZipArchive,
} from '../../../packages/shared/src/print-file/zip.ts'
import {
  addWaste,
  maybeApplied,
  parseSlice,
  parseWaste,
} from '../../../packages/shared/src/orca-spooler/spooler-waste.ts'

// A small synthetic DOM for the XML parser boundary, preserving direct child order.
function element(tagName: string, attrs: Record<string, string>) {
  return { tagName, getAttribute: (name: string) => attrs[name] ?? null }
}
function documentOf(
  plates: {
    tagName: string
    getAttribute: (name: string) => string | null
  }[][],
): Document {
  return {
    querySelector: () => null,
    getElementsByTagName: () => plates.map((children) => ({ children })),
  } as unknown as Document
}
const metadata = (index: string) =>
  element('metadata', { key: 'index', value: index })
const filament = (attrs: Record<string, string>) => element('filament', attrs)

test('slice selection preserves plate order, valid slots, colours and unknown plate state', () => {
  const doc = documentOf([
    [
      metadata('1'),
      filament({
        id: '1',
        used_g: '1.125',
        tray_info_idx: 'P',
        color: '#aabbccff',
        type: 'PLA',
      }),
      filament({ id: '2', used_g: 'nan' }),
    ],
    [metadata('2'), filament({ id: '3', used_g: '9.876', color: 'invalid' })],
  ])
  const parse = () => doc
  expect(parseSlice('<config/>', 'plate_1.gcode', parse)).toEqual([
    { n: 1, grams: 1.12, preset: 'P', colour: 'AABBCC', material: 'PLA' },
  ])
  expect(parseSlice('<config/>', 'plate_2.gcode', parse)).toEqual([
    { n: 3, grams: 9.88, preset: '', colour: '', material: '' },
  ])
  expect(parseSlice('<config/>', 'unknown', parse)).toBeNull()
  expect(
    parseSlice('<config/>', 'plate_9', () =>
      documentOf([[metadata('1'), filament({ id: '1', used_g: '2' })]]),
    ),
  ).toEqual([{ n: 1, grams: 2, preset: '', colour: '', material: '' }])
})

test('waste shares honor tools, relative extrusion, reset, retractions and bare flush markers', () => {
  const lines = [
    'M83',
    'G1 E10',
    ';TYPE:Support material',
    'G1 E5',
    '; FLUSH_START',
    'G1 E5',
    '; FLUSH_END',
    'T1',
    '; FEATURE: prime tower',
    'G1 E4',
    'G1 E-2',
    ';CONFIG_BLOCK_START',
    '; FLUSH_START',
    'G1 E100',
    ';CONFIG_BLOCK_END',
    ';TYPE:wall',
    'G1 E4',
    'M82',
    'G92 E5',
    'G1 E7',
  ]
  expect([...parseWaste(lines)]).toEqual([
    [1, [0.25, 0.25]],
    [2, [0, 0.4]],
  ])
})

test('only uncertain writes may have applied', () => {
  expect([
    maybeApplied({ kind: 'not-sent' }),
    maybeApplied({ kind: 'http', status: 404 }),
    maybeApplied({ kind: 'http', status: 500 }),
    maybeApplied({ kind: 'url', reason: 'connection-refused' }),
    maybeApplied({ kind: 'url', reason: 'name-resolution' }),
    maybeApplied({ kind: 'url', reason: 'other' }),
    maybeApplied({ kind: 'other' }),
  ]).toEqual([false, false, true, false, false, true, true])
})

function zip(entries: [string, string][]): Uint8Array {
  const locals: Buffer[] = [],
    central: Buffer[] = []
  let offset = 0
  for (const [path, text] of entries) {
    const name = Buffer.from(path),
      data = Buffer.from(text),
      local = Buffer.alloc(30),
      header = Buffer.alloc(46)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt32LE(crc32(data), 16)
    header.writeUInt32LE(data.length, 20)
    header.writeUInt32LE(data.length, 24)
    header.writeUInt16LE(name.length, 28)
    header.writeUInt32LE(offset, 42)
    locals.push(local, name, data)
    central.push(header, name)
    offset += local.length + name.length + data.length
  }
  const directory = Buffer.concat(central),
    end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

test('archive waste is attached only to matching slots and an unambiguous plate', async () => {
  const entries: [string, string][] = [
    ['Metadata/plate_1.gcode', 'M83\nG1 E3\n;TYPE:purge\nG1 E1\n'],
    ['Metadata/plate_2.gcode', 'M83\n;TYPE:support\nG1 E2\n'],
  ]
  const archive = await ZipArchive.open(bufferSource(zip(entries)))
  const items = [
    { n: 1, grams: 10, preset: '', colour: '', material: '' },
    { n: 2, grams: 4, preset: '', colour: '', material: '' },
  ]
  await addWaste(items, archive, 'unknown')
  expect(items).toEqual([
    { n: 1, grams: 10, preset: '', colour: '', material: '' },
    { n: 2, grams: 4, preset: '', colour: '', material: '' },
  ])
  await addWaste(items, archive, 'plate_1.gcode')
  expect(items).toEqual([
    { n: 1, grams: 10, preset: '', colour: '', material: '', ws: 0, wp: 0.25 },
    { n: 2, grams: 4, preset: '', colour: '', material: '' },
  ])
})

test('rejects invalid and oversized XML and ignores invalid filament weights', () => {
  const invalid = {
    querySelector: () => ({}),
    getElementsByTagName: () => [],
  } as unknown as Document
  expect(() => parseSlice('<broken>', '', () => invalid)).toThrow(
    'Invalid slice metadata XML',
  )
  expect(() =>
    parseSlice('x'.repeat(4 * 1024 * 1024 + 1), '', () => invalid),
  ).toThrow('Slice metadata is too large')
  expect(
    parseSlice('<config/>', '', () =>
      documentOf([
        [
          metadata('1'),
          filament({ id: '1', used_g: 'Infinity' }),
          filament({ id: '2', used_g: '0x10' }),
          filament({ id: '3', used_g: '-1' }),
          filament({ id: '4', used_g: '3' }),
        ],
      ]),
    ),
  ).toEqual([{ n: 4, grams: 3, preset: '', colour: '', material: '' }])
})
