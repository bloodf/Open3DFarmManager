// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { crc32 } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  plateSummary,
  gcodeSummary,
  setupLine,
  readSetup,
  jobFilaments,
} from '../../../packages/shared/src/orca-kobra/kobra-setup-summary.ts'

function archive(entries: Record<string, string>): Uint8Array {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, content] of Object.entries(entries)) {
    const n = Buffer.from(name)
    const data = Buffer.from(content)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(n.length, 26)
    const directory = Buffer.alloc(46)
    directory.writeUInt32LE(0x02014b50)
    directory.writeUInt32LE(crc32(data), 16)
    directory.writeUInt32LE(data.length, 20)
    directory.writeUInt32LE(data.length, 24)
    directory.writeUInt16LE(n.length, 28)
    directory.writeUInt32LE(offset, 42)
    locals.push(local, n, data)
    central.push(directory, n)
    offset += local.length + n.length + data.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(central.length / 2, 8)
  end.writeUInt16LE(central.length / 2, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

const bytes = (value: string) => new TextEncoder().encode(value)
const blank = { thumbnail: '', seconds: 0, grams: 0, metres: 0, filaments: {} }

describe('Kobra setup summaries', () => {
  it('reads metadata without a model and preserves duplicate usage', async () => {
    const result = await plateSummary(
      archive({
        'Metadata/plate_2.png': 'PNG',
        'Metadata/slice_info.config':
          '<root><plate><metadata key="index" value="2"/><metadata key="prediction" value="42.9"/><metadata key="weight" value="-3"/><filament id="1" type="PLA" color="#abc123" used_g="1.25" used_m="2"/><filament id="1" type="PETG" used_g="3" used_m="4"/></plate></root>',
      }),
      2,
    )
    expect(result).toEqual({
      thumbnail: 'UE5H',
      seconds: 42,
      grams: 0,
      metres: 6,
      filaments: { 0: { type: 'PETG', colour: '', grams: 3 } },
    })
    expect(await plateSummary(bytes('bad'))).toEqual(blank)
    expect(
      await plateSummary(archive({ 'Metadata/slice_info.config': '<broken>' })),
    ).toEqual(blank)
  })
  it('defaults invalid plate indices and enforces the thumbnail limit', async () => {
    const atLimit = archive({ 'Metadata/plate_1.png': 'a'.repeat(512 * 1024) })
    expect((await plateSummary(atLimit, '-1')).thumbnail.length).toBe(699052)
    const tooLarge = archive({
      'Metadata/plate_1.png': 'a'.repeat(512 * 1024 + 1),
    })
    expect(await plateSummary(tooLarge, 0)).toEqual(blank)
    expect(
      gcodeSummary(bytes('; filament used [g] = 0x10, NaN, -1\n')).grams,
    ).toBe(0)
  })
  it('parses statistics, first values, previews and invalid values', () => {
    expect(
      gcodeSummary(
        bytes(
          '; thumbnail begin 2x2 4\n; QUJD\n; thumbnail end\n; estimated printing time (normal mode) = 1h 2m 3s\n; filament used [g] = 1.25, -2, bad\n; filament used [mm] = 1500, 500\n; filament_type = PLA;PETG;ABS\n; filament_colour = #abcdef;#123456\n; filament used [g] = 99\n',
        ),
      ),
    ).toEqual({
      thumbnail: 'QUJD',
      seconds: 3723,
      grams: 1.25,
      metres: 2,
      filaments: { 0: { type: 'PLA', colour: '#abcdef', grams: 1.25 } },
    })
    expect(gcodeSummary(bytes('; filament_type = PLA;PETG\n'))).toEqual({
      ...blank,
      filaments: {
        0: { type: 'PLA', colour: '', grams: 0 },
        1: { type: 'PETG', colour: '', grams: 0 },
      },
    })
  })
  it('serializes sorted setup and reads only the last object in the tail', () => {
    expect(setupLine({ z: 'é', a: { y: true, x: 2 } })).toBe(
      '; kobracontrol_setup = {"a":{"x":2,"y":true},"z":"\\u00e9"}\n',
    )
    expect(readSetup(bytes(setupLine({ z: 2 }) + setupLine({ a: 1 })))).toEqual(
      { a: 1 },
    )
    expect(
      readSetup(bytes(setupLine({ a: 1 }) + '; kobracontrol_setup = []\n')),
    ).toBeNull()
    expect(readSetup(bytes(setupLine({ a: 1 }) + 'x'.repeat(65536)))).toBeNull()
  })
  it('selects chosen filaments or falls back to plate and normalizes material', () => {
    const plate = {
      ...blank,
      filaments: {
        2: { type: 'PLA Plus', colour: 'abc123ff', grams: 1.234 },
        0: { type: 'PETG', colour: 'bad', grams: 3 },
      },
    }
    expect(
      jobFilaments(
        [-1, -1, 4, 0],
        [{}, {}, { colour: 'invalid', type: 'silk-pla' }],
        plate,
      ),
    ).toEqual([
      {
        index: 2,
        colour: '#ABC123',
        type: 'silk-pla',
        family: 'PLA',
        material: 'PLA SILK',
        grams: 1.23,
      },
      {
        index: 3,
        colour: '#FFFFFF',
        type: '',
        family: '',
        material: '',
        grams: 0,
      },
    ])
    expect(jobFilaments([], [], plate).map((f) => f.index)).toEqual([0, 2])
  })
})
