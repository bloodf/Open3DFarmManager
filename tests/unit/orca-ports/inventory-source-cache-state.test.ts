// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  listKey,
  listedGet,
  listedPut,
  type CacheMemory,
} from '../../../packages/shared/src/orca-spooler/inventory-source-cache-state'

const identity = {
  farm: 'farm-a',
  originKey: 'https://inventory.example',
  archived: false,
}
const prior: CacheMemory = {
  farm: 'farm-a',
  key: '1df927e59db98243',
  spools: [{ id: 7 }],
  sig: '6d1865fb74533d31126e0a9a7a681303bac075907882b0ddd184f704aebbde7e',
  at: 10,
}

describe('pure upstream inventory cache state', () => {
  it('hashes exact origin newline Python archived mode, without folding farm into upstream key', () => {
    expect(listKey(identity)).toEqual({ kind: 'key', key: '1df927e59db98243' })
    expect(listKey({ ...identity, archived: true })).toEqual({
      kind: 'key',
      key: '332d87d0a821d2ec',
    })
    expect(listKey({ ...identity, farm: 'farm-b' })).toEqual({
      kind: 'key',
      key: '1df927e59db98243',
    })
    expect(listKey({ ...identity, originKey: 'inventário' })).toEqual({
      kind: 'key',
      key: 'c129949058454f22',
    })
    expect(listKey({ ...identity, originKey: '' })).toEqual({
      kind: 'refused',
      reason: 'invalid-identity',
    })
    expect(listKey({ ...identity, originKey: '\ud800' })).toEqual({
      kind: 'refused',
      reason: 'invalid-identity',
    })
  })
  it('stores source-derived ASCII-escaped sorted JSON signature and data-only persist plan', () => {
    expect(
      listedPut({
        identity,
        spools: [{ weight: 1.25, name: 'Café 😀', id: 7 }],
        now: 20,
      }),
    ).toEqual({
      kind: 'stored',
      memory: {
        farm: 'farm-a',
        key: '1df927e59db98243',
        spools: [{ weight: 1.25, name: 'Café 😀', id: 7 }],
        sig: '7d0f6619d826e5a4dbe08823af61465906fd0247eaad32fa3197030d9e0379fb',
        at: 20,
      },
      persist: {
        farm: 'farm-a',
        key: '1df927e59db98243',
        spools: [{ weight: 1.25, name: 'Café 😀', id: 7 }],
      },
    })
    const result = listedPut({
      identity,
      spools: [{ z: null, small: 1e-7, array: [2, 1], a: true }],
      now: 21,
    })
    expect(result.kind === 'stored' ? result.memory.sig : result).toBe(
      '4e0981aa26634731c64afadee5336c28e993be4087e26c3159fa9907c27f7b3a',
    )
  })
  it('updates read time but suppresses unchanged persistence, including empty lists', () => {
    expect(
      listedPut({ identity, priorMemory: prior, spools: [{ id: 7 }], now: 22 }),
    ).toEqual({ kind: 'stored', memory: { ...prior, at: 22 }, persist: null })
    expect(listedPut({ identity, spools: [], now: 23 })).toEqual({
      kind: 'stored',
      memory: {
        farm: 'farm-a',
        key: '1df927e59db98243',
        spools: [],
        sig: '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945',
        at: 23,
      },
      persist: { farm: 'farm-a', key: '1df927e59db98243', spools: [] },
    })
  })
  it('serves valid memory first without inspecting unused persisted data', () => {
    expect(
      listedGet({
        identity,
        priorMemory: prior,
        persisted: 'bad',
        persistedAt: -1,
      }),
    ).toEqual({
      kind: 'hit',
      memory: prior,
      spools: [{ id: 7 }],
      source: 'memory',
    })
    expect(listedGet({ identity })).toEqual({ kind: 'miss', memory: null })
  })
  it('hydrates a matching persisted list, filters non-dicts and resets signature like upstream', () => {
    const result = listedGet({
      identity,
      persisted: {
        farm: 'farm-a',
        key: '1df927e59db98243',
        spools: [null, 7, [], { id: 7 }],
      },
      persistedAt: 30,
    })
    expect(result).toEqual({
      kind: 'hit',
      memory: { ...prior, sig: '', at: 30 },
      spools: [{ id: 7 }],
      source: 'persisted',
    })
    expect(
      listedPut({
        identity,
        priorMemory: { ...prior, sig: '', at: 30 },
        spools: [{ id: 7 }],
        now: 31,
      }),
    ).toEqual({
      kind: 'stored',
      memory: { ...prior, at: 31 },
      persist: { farm: 'farm-a', key: '1df927e59db98243', spools: [{ id: 7 }] },
    })
  })
  it('never serves same-number spools from another farm, source or archived display mode', () => {
    for (const other of [
      { ...identity, farm: 'farm-b' },
      { ...identity, originKey: 'source-b' },
      { ...identity, archived: true },
    ]) {
      expect(listedGet({ identity: other, priorMemory: prior })).toEqual({
        kind: 'miss',
        memory: prior,
      })
      expect(
        listedGet({
          identity: other,
          priorMemory: prior,
          persisted: { farm: prior.farm, key: prior.key, spools: [{ id: 7 }] },
          persistedAt: 40,
        }),
      ).toEqual({ kind: 'refused', reason: 'identity-mismatch', memory: prior })
      const stored = listedPut({
        identity: other,
        priorMemory: prior,
        spools: [{ id: 7 }],
        now: 41,
      })
      expect(stored.kind === 'stored' ? stored.persist : stored).toEqual({
        farm: other.farm,
        key: other.archived
          ? '332d87d0a821d2ec'
          : other.originKey === 'source-b'
            ? '525885b20633848a'
            : '1df927e59db98243',
        spools: [{ id: 7 }],
      })
    }
  })
  it('retains last-good identity when persisted data or new spools are invalid', () => {
    for (const value of [null, {}, [{ id: NaN }], [7], [{ id: undefined }]]) {
      expect(
        listedPut({ identity, priorMemory: prior, spools: value, now: 50 }),
      ).toEqual({ kind: 'refused', reason: 'invalid-snapshot', memory: prior })
    }
    expect(
      listedGet({
        identity: { ...identity, farm: 'farm-b' },
        priorMemory: prior,
        persisted: {},
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-snapshot', memory: prior })
    expect(
      listedGet({ identity, priorMemory: { ...prior, spools: [{ id: 8 }] } }),
    ).toEqual({ kind: 'refused', reason: 'invalid-snapshot', memory: null })
    expect(
      listedPut({ identity, priorMemory: prior, spools: [], now: -1 }),
    ).toEqual({ kind: 'refused', reason: 'invalid-time', memory: prior })
    expect(
      listedGet({
        identity,
        persisted: { farm: 'farm-a', key: prior.key, spools: [] },
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-time', memory: null })
  })
  it('bounds counts, strings, nesting and cycles without invoking JSON callbacks', () => {
    expect(
      listedPut({
        identity,
        spools: Array.from({ length: 1001 }, () => ({})),
        now: 1,
      }),
    ).toEqual({ kind: 'refused', reason: 'limit-exceeded', memory: null })
    expect(
      listedPut({ identity, spools: [{ text: 'x'.repeat(1048577) }], now: 1 }),
    ).toEqual({ kind: 'refused', reason: 'limit-exceeded', memory: null })
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    expect(listedPut({ identity, spools: [cycle], now: 1 })).toEqual({
      kind: 'refused',
      reason: 'invalid-snapshot',
      memory: null,
    })
    expect(
      listedPut({
        identity,
        spools: [
          {
            get id() {
              throw new Error('must not run')
            },
          },
        ],
        now: 1,
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-snapshot', memory: null })
    expect(
      listedPut({
        identity,
        spools: [
          {
            toJSON() {
              throw new Error('must not run')
            },
          },
        ],
        now: 1,
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-snapshot', memory: null })
    expect(listedPut({ identity, spools: [{}], now: 1 }).kind).toBe('stored')
  })
  it('rejects unsafe numeric data, excessive depth and node work', () => {
    expect(
      listedPut({ identity, spools: [{ id: 9007199254740992 }], now: 1 }),
    ).toEqual({ kind: 'refused', reason: 'invalid-snapshot', memory: null })
    let nested: unknown = { id: 7 }
    for (let i = 0; i < 17; i++) nested = { nested }
    expect(listedPut({ identity, spools: [nested], now: 1 })).toEqual({
      kind: 'refused',
      reason: 'limit-exceeded',
      memory: null,
    })
    expect(
      listedPut({
        identity,
        spools: Array.from({ length: 1000 }, () => ({
          values: Array.from({ length: 20 }, () => 1),
        })),
        now: 1,
      }),
    ).toEqual({ kind: 'refused', reason: 'limit-exceeded', memory: null })
    expect(
      listedPut({ identity, spools: [{ id: 9007199254740991 }], now: 1 }).kind,
    ).toBe('stored')
  })
  it('does not execute accessor-bearing identities or operation wrappers', () => {
    const badIdentity = {
      ...identity,
      get originKey(): string {
        throw new Error('must not run')
      },
    }
    expect(listKey(badIdentity)).toEqual({
      kind: 'refused',
      reason: 'invalid-identity',
    })
    expect(
      listedPut({
        identity,
        priorMemory: prior,
        get spools(): unknown {
          throw new Error('must not run')
        },
        now: 1,
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-snapshot', memory: prior })
    expect(
      listedGet({
        identity,
        priorMemory: prior,
        get persisted(): unknown {
          throw new Error('must not run')
        },
      }),
    ).toEqual({
      kind: 'hit',
      memory: prior,
      spools: [{ id: 7 }],
      source: 'memory',
    })
  })
  it('owns snapshots so later caller edits cannot change memory', () => {
    const rows = [{ id: 7 }]
    const result = listedPut({ identity, spools: rows, now: 60 })
    rows[0]!.id = 8
    expect(result.kind === 'stored' ? result.memory.spools : result).toEqual([
      { id: 7 },
    ])
  })
})
