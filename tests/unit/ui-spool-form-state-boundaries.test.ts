// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  activeSpoolStorageKey,
  readActiveSpoolAssignments,
} from '../../apps/farm/app/utils/slot-spools.ts'
import {
  safeReadStored,
  safeWriteStored,
  sameSlots,
  snapshotImportRequest,
} from '../../apps/farm/app/utils/spool-form-state.ts'

/** In-memory stand-in for `localStorage`; no browser is involved. */
function fakeStorage(initial: Record<string, string> = {}) {
  const entries = new Map(Object.entries(initial))
  let full = false
  return {
    entries,
    fill: () => {
      full = true
    },
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full) throw new DOMException('full', 'QuotaExceededError')
      entries.set(key, value)
    },
  }
}

function useStorage(storage: Pick<Storage, 'getItem'>) {
  vi.stubGlobal('window', { localStorage: storage })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('spool form state without usable storage', () => {
  it.each([null, undefined])('treats %s storage as empty', (storage) => {
    expect(safeReadStored(storage, 'key')).toBeNull()
    expect(() => safeWriteStored(storage, 'key', '{}')).not.toThrow()
  })

  it('returns stored text unchanged, including an empty string', () => {
    const storage = fakeStorage({ empty: '', broken: '{"external":' })
    expect(safeReadStored(storage, 'empty')).toBe('')
    expect(safeReadStored(storage, 'broken')).toBe('{"external":')
    expect(safeReadStored(storage, 'missing')).toBeNull()
  })

  it('keeps the previous value when a write exceeds the quota', () => {
    const storage = fakeStorage()
    safeWriteStored(storage, 'key', '{"external":1}')
    storage.fill()
    expect(() =>
      safeWriteStored(storage, 'key', '{"external":2}'),
    ).not.toThrow()
    expect(safeReadStored(storage, 'key')).toBe('{"external":1}')
  })

  it('reads no assignments outside a window', () => {
    expect(readActiveSpoolAssignments('farm-a', 'printer')).toEqual({})
  })

  it('reads no assignments when access to storage itself is denied', () => {
    vi.stubGlobal('window', {
      get localStorage(): Storage {
        throw new DOMException('denied', 'SecurityError')
      },
    })
    expect(readActiveSpoolAssignments('farm-a', 'printer')).toEqual({})
  })

  it('reads no assignments when reading an entry throws', () => {
    useStorage({
      getItem: () => {
        throw new DOMException('denied', 'SecurityError')
      },
    })
    expect(readActiveSpoolAssignments('farm-a', 'printer')).toEqual({})
  })
})

describe('stored active spool assignments', () => {
  const key = activeSpoolStorageKey('farm-a', 'printer')

  it.each([
    '',
    'not json',
    '{"external":',
    'null',
    'true',
    '7',
    '"external"',
    '[1,2]',
  ])('ignores the serialized value %j', (raw) => {
    useStorage(fakeStorage({ [key]: raw }))
    expect(readActiveSpoolAssignments('farm-a', 'printer')).toEqual({})
  })

  it('keeps only bounded slot names with positive safe integer ids', () => {
    const longest = 's'.repeat(32)
    useStorage(
      fakeStorage({
        [key]: JSON.stringify({
          external: 1,
          [longest]: Number.MAX_SAFE_INTEGER,
          '': 2,
          [`${longest}s`]: 3,
          zero: 0,
          negative: -1,
          fraction: 1.5,
          unsafe: Number.MAX_SAFE_INTEGER + 1,
          text: '4',
          nothing: null,
          nested: { spoolId: 5 },
          list: [6],
        }),
      }),
    )
    expect(readActiveSpoolAssignments('farm-a', 'printer')).toEqual({
      external: 1,
      [longest]: Number.MAX_SAFE_INTEGER,
    })
  })
})

describe('active spool assignments per farm', () => {
  it('isolates the same printer key between farms, even after a failed write', () => {
    const first = fakeStorage()
    useStorage(first)
    safeWriteStored(
      first,
      activeSpoolStorageKey('farm-a', 'printer'),
      '{"external":1}',
    )
    expect(readActiveSpoolAssignments('farm-b', 'printer')).toEqual({})

    safeWriteStored(
      first,
      activeSpoolStorageKey('farm-b', 'printer'),
      '{"external":2}',
    )
    first.fill()
    safeWriteStored(
      first,
      activeSpoolStorageKey('farm-b', 'printer'),
      '{"external":3}',
    )

    expect(readActiveSpoolAssignments('farm-a', 'printer')).toEqual({
      external: 1,
    })
    expect(readActiveSpoolAssignments('farm-b', 'printer')).toEqual({
      external: 2,
    })
    expect(readActiveSpoolAssignments('farm-a', 'other')).toEqual({})
    expect(first.entries.size).toBe(2)
  })

  it('does not let a corrupt entry in one farm hide another farm', () => {
    useStorage(
      fakeStorage({
        [activeSpoolStorageKey('farm-a', 'printer')]: '{',
        [activeSpoolStorageKey('farm-b', 'printer')]: '{"external":2}',
      }),
    )
    expect(readActiveSpoolAssignments('farm-a', 'printer')).toEqual({})
    expect(readActiveSpoolAssignments('farm-b', 'printer')).toEqual({
      external: 2,
    })
  })
})

describe('spool form snapshots', () => {
  it('detaches the simulated request from later form edits', () => {
    const form = {
      source: 'first',
      bearerToken: 'secret',
      options: { onConflict: 'keep-local' },
    }
    const snapshot = snapshotImportRequest(form)
    form.source = 'second'
    form.bearerToken = ''
    form.options.onConflict = 'changed'

    expect(snapshot).toEqual({
      source: 'first',
      bearerToken: 'secret',
      options: { onConflict: 'keep-local' },
    })
  })

  it('compares empty and prefix slot lists', () => {
    expect(sameSlots([], [])).toBe(true)
    expect(sameSlots(['A', 'B'], ['A'])).toBe(false)
    expect(sameSlots([], ['A'])).toBe(false)
  })
})
