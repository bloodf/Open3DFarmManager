/**
 * Boundary regressions for the library view helpers. Pure: rows are literals
 * and the upload runs on an XMLHttpRequest double, so nothing leaves the process.
 */
import { describe, expect, test } from 'vitest'
import {
  compatibleWith,
  formatBytes,
  formatDuration,
  locationLabel,
  materials,
  nozzles,
  safeColour,
  totalGrams,
  uploadFile,
  validateLibraryUpload,
  type LibraryItem,
  type LibraryMetadata,
  type LibraryVersion,
  type PrinterProfile,
} from '../../apps/farm/app/utils/library-view.ts'

/** A stored row as it arrives over the wire, whatever its declared type. */
const metadata = (value: unknown) => value as LibraryMetadata

const version = (over: Record<string, unknown> = {}) =>
  ({
    id: 'version-1',
    itemId: 'item-1',
    versionNumber: 1,
    kind: 'gcode',
    metadata: { printerModel: 'Voron 2.4', tools: [{ nozzleDiameter: 0.4 }] },
    ...over,
  }) as unknown as LibraryVersion

const item = (id: string, over: Record<string, unknown> = {}): LibraryItem => ({
  id,
  title: id,
  tags: [],
  archived: false,
  createdAt: 1,
  latest: version(over),
})

const profile = (nozzleDiameterMm: number | null): PrinterProfile => ({
  assignmentId: 'assignment-1',
  effective: {
    values: { model: 'Voron 2.4', nozzleDiameterMm },
    compatibleModels: [],
  },
})

const ids = (items: LibraryItem[]) => items.map((entry) => entry.id)

describe('storage location', () => {
  test('names only the two known locations', () => {
    expect(locationLabel('server')).toBe('Servidor')
    expect(locationLabel('connector')).toBe('Connector')
  })

  test.each([undefined, null, '', 'Connector', 'cloud'])(
    'never presents %j as server storage',
    (value) => {
      expect(locationLabel(value as never)).toBe('não informado')
    },
  )
})

describe('estimated time', () => {
  test('keeps zero and rounds to the minute', () => {
    expect(formatDuration(0)).toBe('0 min')
    expect(formatDuration(89)).toBe('1 min')
    expect(formatDuration(5400)).toBe('1 h 30 min')
  })

  test.each([-1, -29, -3600, null, '60', Number.NaN, Infinity])(
    'reports %j as not informed instead of a duration',
    (value) => {
      expect(formatDuration(value as never)).toBe('não informado')
    },
  )
})

describe('sizes', () => {
  test('keeps the unit boundaries', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(1023)).toBe('1023 B')
    expect(formatBytes(1024)).toBe('1,0 KiB')
    expect(formatBytes(1024 ** 4)).toBe('1,0 TiB')
  })

  test.each([-1, null, undefined, '2048', Number.NaN, Infinity])(
    'reports %j as not informed instead of a size',
    (value) => {
      expect(formatBytes(value as never)).toBe('não informado')
    },
  )

  test('keeps the upload limit at exactly 512 MiB', () => {
    const limit = 512 * 1024 * 1024
    expect(
      validateLibraryUpload({ name: 'a.3mf', size: limit }),
    ).toBeUndefined()
    for (const size of [limit + 1, 1.5, -1, Number.NaN, Infinity])
      expect(validateLibraryUpload({ name: 'a.3mf', size })).toBe(
        'O arquivo deve ter entre 1 byte e 512 MiB.',
      )
  })
})

describe('malformed tool metadata', () => {
  test.each([{}, 'PLA', 7, null])(
    'reads tools stored as %j as absent',
    (tools) => {
      const row = metadata({ tools })
      expect(totalGrams(row)).toBeUndefined()
      expect(nozzles(row)).toEqual([])
      expect(materials(row)).toEqual([])
    },
  )

  test('skips entries that are not tool records', () => {
    const row = metadata({
      tools: [
        null,
        'PETG',
        { nozzleDiameter: 0.4, filamentType: 'PLA', filamentGrams: 2 },
      ],
    })
    expect(totalGrams(row)).toBe(2)
    expect(nozzles(row)).toEqual([0.4])
    expect(materials(row)).toEqual([{ type: 'PLA', colour: undefined }])
  })

  test.each([null, '12', -5, Number.NaN, Infinity])(
    'never counts %j as a filament weight',
    (filamentGrams) => {
      expect(totalGrams(metadata({ tools: [{ filamentGrams }] }))).toBe(
        undefined,
      )
      expect(
        totalGrams(
          metadata({ tools: [{ filamentGrams: 12.5 }, { filamentGrams }] }),
        ),
      ).toBe(12.5)
    },
  )

  test('keeps a real zero and refuses a total that overflows', () => {
    expect(totalGrams({ tools: [{ filamentGrams: 0 }] })).toBe(0)
    expect(
      totalGrams({ tools: [{ filamentGrams: Number.MAX_VALUE }] }),
    ).toBeUndefined()
  })

  test.each([null, '0.4', 0, -0.4, Number.NaN, Infinity])(
    'never lists %j as a nozzle diameter',
    (nozzleDiameter) => {
      expect(
        nozzles(
          metadata({ tools: [{ nozzleDiameter }, { nozzleDiameter: 0.6 }] }),
        ),
      ).toEqual([0.6])
    },
  )

  test('lists only textual materials and paints only textual colours', () => {
    expect(
      materials(
        metadata({
          tools: [
            { filamentType: 5, filamentColour: ['#ff0000'] },
            { filamentType: '', filamentColour: '#00ff00' },
          ],
        }),
      ),
    ).toEqual([{ type: undefined, colour: '#00ff00' }])
    expect(safeColour(['#ff0000'] as never)).toBeUndefined()
    expect(safeColour('#FF0000')).toBe('#FF0000')
  })
})

describe('compatibility filter', () => {
  test.each([{}, 'PLA', [null], [null, 'x']])(
    'does not crash on tools stored as %j',
    (tools) => {
      const row = item('broken', {
        metadata: { printerModel: 'Ender 3', tools },
      })
      expect(ids(compatibleWith([row], profile(0.4)))).toEqual([])
      expect(ids(compatibleWith([row], profile(null)))).toEqual([])
    },
  )

  test('keeps tool positions when an entry is unreadable', () => {
    const one = item('one', {
      metadata: { printerModel: 'Voron 2.4', tools: [null] },
    })
    const two = item('two', {
      metadata: {
        printerModel: 'Voron 2.4',
        tools: [null, { nozzleDiameter: 0.4 }],
      },
    })
    // A single-nozzle profile still has no second tool for the second file.
    expect(ids(compatibleWith([one, two], profile(0.4)))).toEqual(['one'])
  })

  test('still blocks a nozzle value it cannot read', () => {
    const row = item('null-nozzle', {
      metadata: {
        printerModel: 'Voron 2.4',
        tools: [{ nozzleDiameter: null }],
      },
    })
    expect(compatibleWith([row], profile(0.4))).toEqual([])
  })

  test.each([undefined, null, '', 'stl', 'GCODE', 'resin'])(
    'never offers a version of kind %j as compatible',
    (kind) => {
      const rows = [item('unknown', { kind }), item('known')]
      expect(ids(compatibleWith(rows, profile(0.4)))).toEqual(['known'])
      // Without a profile nothing is being claimed, so nothing is hidden.
      expect(ids(compatibleWith(rows, undefined))).toEqual(['unknown', 'known'])
    },
  )
})

type Outcome = { status: number; responseText: string }

/** The slice of XMLHttpRequest uploadFile uses; send() answers at once. */
function xhrDouble(outcome: Outcome) {
  const calls = { open: 0, send: 0 }
  const xhr = {
    status: 0,
    responseText: '',
    upload: {},
    onload: undefined as undefined | (() => void),
    open: () => void calls.open++,
    setRequestHeader: () => {},
    send() {
      calls.send++
      Object.assign(xhr, outcome)
      xhr.onload?.()
    },
  }
  return { xhr: xhr as unknown as XMLHttpRequest, calls }
}

const upload = (outcome: Outcome) => {
  const double = xhrDouble(outcome)
  const result = uploadFile(
    {
      farmId: 'farm-1',
      file: { name: 'a.gcode' } as File,
      title: '',
      tags: [],
      notes: '',
    },
    () => {},
    double.xhr,
  )
  return { result, calls: double.calls }
}

describe('upload response version identity', () => {
  const stored = { id: 'version-1', itemId: 'item-1', versionNumber: 1 }
  const body = (value: unknown) => ({
    status: 201,
    responseText: JSON.stringify(value),
  })

  test('accepts a created version', async () => {
    const answer = { version: { ...stored, metadata: {} }, deduplicated: false }
    await expect(upload(body(answer)).result).resolves.toEqual(answer)
  })

  test.each([
    ['an unreadable body', { status: 201, responseText: '<html>' }],
    ['an empty body', { status: 201, responseText: '' }],
    ['a null body', body(null)],
    ['no version', body({ deduplicated: false })],
    ['no id', body({ version: { ...stored, id: undefined, metadata: {} } })],
    ['an empty id', body({ version: { ...stored, id: '', metadata: {} } })],
    ['no item', body({ version: { ...stored, itemId: 4, metadata: {} } })],
    [
      'version zero',
      body({ version: { ...stored, versionNumber: 0, metadata: {} } }),
    ],
    [
      'a textual version number',
      body({ version: { ...stored, versionNumber: '1', metadata: {} } }),
    ],
    ['no metadata', body({ version: stored })],
  ])(
    'does not report success for %s, and sends once',
    async (_case, outcome) => {
      const { result, calls } = upload(outcome)
      await expect(result).rejects.toThrow('Não foi possível enviar o arquivo.')
      expect(calls).toEqual({ open: 1, send: 1 })
    },
  )
})
