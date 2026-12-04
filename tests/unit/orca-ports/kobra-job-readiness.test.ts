// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { crc32 } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  observeReady,
  plateSource,
  remoteName,
  supportedTask,
} from '../../../packages/shared/src/orca-kobra/kobra-job-readiness.ts'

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

describe('Kobra job qualification', () => {
  it('normalizes printer names with source extension and length rules', () => {
    expect(remoteName(' .Peça/1.gcode.3MF')).toBe('Peça_1.gcode')
    expect(remoteName('...')).toBe('kobracontrol.gcode')
    expect(remoteName('a'.repeat(121))).toBe('a'.repeat(120) + '.gcode')
  })
  it('turns off only explicitly unsupported options and preserves unknown fields', () => {
    expect(
      supportedTask(
        { auto_leveling_support: false, camera_timelapse_support: 0 },
        { auto_leveling: true, timelapse: true, extra: 7 },
      ),
    ).toEqual({ auto_leveling: false, timelapse: true, extra: 7 })
  })
  it('observes readiness without invoking a command', () => {
    const input = {
      connected: false,
      printerPresent: false,
      noCertificate: true,
      error: '',
      host: 'printer',
      waited: false,
    }
    expect(observeReady(input)).toEqual({ kind: 'wait', timeoutSeconds: 10 })
    expect(observeReady({ ...input, waited: true })).toEqual({
      kind: 'refused',
      reason: 'the printer at printer did not answer',
      noCertificate: true,
    })
    expect(
      observeReady({ ...input, connected: true, printerPresent: true }),
    ).toEqual({ kind: 'ready' })
  })
  it('selects exact plate and keeps filament order, zero and duplicate overwrite', async () => {
    const data = archive({
      'Metadata/plate_2.gcode': 'G28\n',
      'Metadata/slice_info.config':
        '<root><plate><metadata key="index" value="2"/><filament id="2" used_g="4.5"/><filament id="1"/><filament id="2" used_g="3"/></plate></root>',
    })
    expect(await plateSource(data, 2)).toEqual({
      kind: 'plate',
      name: 'Metadata/plate_2.gcode',
      size: 4,
      weights: [
        [1, 3],
        [0, 0],
      ],
    })
    expect(await plateSource(data, 0)).toEqual({
      kind: 'refused',
      reason: 'missing-plate',
      plate: 1,
    })
  })
  it('treats malformed metadata as absent and does not match case-insensitive names', async () => {
    const data = archive({
      'Metadata/plate_1.gcode': 'x',
      'Metadata/slice_info.config': '<root><plate>',
    })
    expect(await plateSource(data)).toEqual({
      kind: 'plate',
      name: 'Metadata/plate_1.gcode',
      size: 1,
      weights: [],
    })
    expect(
      await plateSource(archive({ 'metadata/plate_1.gcode': 'x' })),
    ).toEqual({ kind: 'refused', reason: 'missing-plate', plate: 1 })
    expect(await plateSource(Buffer.from('G28'))).toEqual({
      kind: 'plain',
      size: 3,
      weights: [],
    })
  })
  it('reads bounded internal XML entities in plate metadata', async () => {
    const data = archive({
      'Metadata/plate_2.gcode': 'x',
      'Metadata/slice_info.config':
        '<!DOCTYPE root [<!ENTITY n "2">]><root><plate><metadata key="index" value="&n;"/><filament id="1" used_g="4"/></plate></root>',
    })
    expect(await plateSource(data, 2)).toEqual({
      kind: 'plate',
      name: 'Metadata/plate_2.gcode',
      size: 1,
      weights: [[0, 4]],
    })
  })
})
