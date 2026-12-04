// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { crc32, deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  observeReady,
  plateSource,
  remoteName,
  supportedTask,
} from '../../../packages/shared/src/orca-kobra/kobra-job-readiness.ts'

function archive(
  entries: ReadonlyArray<readonly [string, string | Uint8Array]>,
  compressed = false,
): Uint8Array {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, content] of entries) {
    const n = Buffer.from(name)
    const data = Buffer.from(content)
    const stored = compressed ? deflateRawSync(data) : data
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt16LE(compressed ? 8 : 0, 8)
    local.writeUInt32LE(stored.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(n.length, 26)
    const directory = Buffer.alloc(46)
    directory.writeUInt32LE(0x02014b50)
    directory.writeUInt32LE(crc32(data), 16)
    directory.writeUInt16LE(compressed ? 8 : 0, 10)
    directory.writeUInt32LE(stored.length, 20)
    directory.writeUInt32LE(data.length, 24)
    directory.writeUInt16LE(n.length, 28)
    directory.writeUInt32LE(offset, 42)
    locals.push(local, n, stored)
    central.push(directory, n)
    offset += local.length + n.length + stored.length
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

const xml =
  '<root label="ação"><plate><metadata key="index" value="2"/><filament id="2" used_g="4.5"/><filament id="1" used_g="0"/></plate></root>'
const selected = {
  kind: 'plate',
  name: 'Metadata/plate_2.gcode',
  size: 4,
  weights: [
    [1, 4.5],
    [0, 0],
  ],
}
function fixture(metadata: string | Uint8Array) {
  return archive([
    ['Metadata/plate_1.gcode', 'x'],
    ['Metadata/plate_2.gcode', 'G28\n'],
    ['Metadata/slice_info.config', metadata],
  ])
}
function utf16(text: string, bigEndian: boolean, bom: boolean) {
  const bytes = Buffer.from((bom ? '\ufeff' : '') + text, 'utf16le')
  return bigEndian ? bytes.swap16() : bytes
}

// Literal outputs reproduced with pinned jobs.py _plate_weights and Python ElementTree.fromstring(bytes).
// files.py manages printer-local file lists and contains no encoding or XML parser.
describe('readiness metadata byte encodings and XML subset', () => {
  it.each([
    ['UTF-8', Buffer.from('<?xml version="1.0" encoding="UTF-8"?>' + xml)],
    ['UTF-8 BOM', Buffer.from('\ufeff' + xml)],
    [
      'long Latin-1 declaration',
      Buffer.from(
        '<?xml version="1.0"' +
          ' '.repeat(600) +
          'encoding="ISO-8859-1"?>' +
          xml,
        'latin1',
      ),
    ],
    [
      'UTF-8 BOM with Latin-1 declaration',
      Buffer.concat([
        Buffer.from([239, 187, 191]),
        Buffer.from(
          '<?xml version="1.0" encoding="ISO-8859-1"?>' + xml,
          'latin1',
        ),
      ]),
    ],
    [
      'stylesheet processing instruction',
      Buffer.from('<?xml-stylesheet href="local"?>' + xml),
    ],
    [
      'Latin-1',
      Buffer.from(
        '<?xml version="1.0" encoding="ISO-8859-1"?>' + xml,
        'latin1',
      ),
    ],
    [
      'ASCII',
      Buffer.from(
        '<?xml version="1.0" encoding="ASCII"?>' + xml.replace('ação', 'abc'),
      ),
    ],
    ...[false, true].flatMap((big) =>
      [false, true].map((bom) => [
        `UTF-16 ${big ? 'BE' : 'LE'} ${bom ? 'BOM' : 'signature'}`,
        utf16('<?xml version="1.0" encoding="UTF-16"?>' + xml, big, bom),
      ]),
    ),
    [
      'Latin-1 C1',
      Buffer.from(
        '<?xml version="1.0" encoding="ISO-8859-1"?>' +
          xml.replace('ação', '\u0080'),
        'latin1',
      ),
    ],
  ])(
    'reads %s with exact plate and filament identities',
    async (_name, metadata) => {
      expect(await plateSource(fixture(metadata), 2)).toEqual(selected)
    },
  )
  it.each([
    ['late declaration', ' \n<?xml version="1.0"?>' + xml],
    ['malformed declaration', '<?xml garbage?>' + xml],
    ['control character', xml.replace('ação', '\u0001')],
    ['malformed XML', '<root><plate>'],
    [
      'mismatched declaration',
      utf16('<?xml version="1.0" encoding="UTF-8"?>' + xml, false, true),
    ],
    ['invalid UTF-8', Buffer.concat([Buffer.from(xml), Buffer.from([255])])],
    [
      'ASCII high byte',
      Buffer.from('<?xml version="1.0" encoding="ASCII"?>' + xml, 'latin1'),
    ],
  ])('keeps source empty weights for %s', async (_name, metadata) => {
    expect(await plateSource(fixture(metadata), 2)).toEqual({
      ...selected,
      weights: [],
    })
  })
  it('refuses unsupported encoding and external entity declarations explicitly', async () => {
    for (const metadata of [
      '<?xml version="1.0" encoding="unknown"?>' + xml,
      '<!DOCTYPE root SYSTEM "file:///private">' + xml,
    ]) {
      expect(await plateSource(fixture(metadata), 2)).toEqual({
        kind: 'refused',
        reason: 'unsupported-metadata',
        plate: 2,
      })
    }
  })
  it('reads bounded deflated metadata using the same plate selection', async () => {
    expect(
      await plateSource(
        archive(
          [
            ['Metadata/plate_2.gcode', 'G28\n'],
            [
              'Metadata/slice_info.config',
              utf16(
                '<?xml version="1.0" encoding="UTF-16"?>' + xml,
                true,
                true,
              ),
            ],
          ],
          true,
        ),
        2,
      ),
    ).toEqual(selected)
  })
  it('refuses oversized metadata before reading it', async () => {
    expect(
      await plateSource(fixture(' '.repeat(8 * 1024 * 1024 + 1)), 2),
    ).toEqual({ kind: 'refused', reason: 'too-large', plate: 2 })
  })
  it('refuses archive identity collisions and unsafe paths without selecting another plate', async () => {
    for (const name of [
      'Metadata/plate_2.gcode',
      'metadata/PLATE_2.gcode',
      '../Metadata/plate_2.gcode',
    ]) {
      expect(
        await plateSource(
          archive([
            ['Metadata/plate_2.gcode', 'first'],
            [name, 'second'],
          ]),
          2,
        ),
      ).toEqual({ kind: 'refused', reason: 'invalid-archive', plate: 2 })
    }
    expect(
      await plateSource(archive([['Metadata/plate_1.gcode', 'x']]), 2),
    ).toEqual({ kind: 'refused', reason: 'missing-plate', plate: 2 })
    expect(await plateSource(Buffer.from('G28'))).toEqual({
      kind: 'plain',
      size: 3,
      weights: [],
    })
    expect(await plateSource(fixture('<root/>'), 2)).toEqual({
      ...selected,
      weights: [],
    })
  })
  it('preserves task fields and readiness transitions without dispatch', () => {
    expect(remoteName(' peça.gcode.3mf')).toBe('peça.gcode')
    expect(
      supportedTask(
        { auto_leveling_support: false },
        {
          task_id: 'same-file-plate-2',
          plate: 2,
          auto_leveling: true,
          unknown: 'kept',
        },
      ),
    ).toEqual({
      task_id: 'same-file-plate-2',
      plate: 2,
      auto_leveling: false,
      unknown: 'kept',
    })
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
    expect(
      observeReady({
        ...input,
        connected: true,
        printerPresent: false,
        waited: true,
        error: 'offline',
      }),
    ).toEqual({ kind: 'refused', reason: 'offline', noCertificate: true })
  })
})
