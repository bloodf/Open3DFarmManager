// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import {
  confirmedSpoolStorageKey,
  MAX_CONFIRMED_SPOOL_BYTES,
  readConfirmedSpools,
  removeConfirmedSpool,
  replaceConfirmedSpool,
  saveConfirmedSpool,
  type SpoolStorage,
} from '../../apps/farm/app/utils/confirmed-spool-storage.ts'

const a = {
  farmId: '00000000-0000-4000-8000-000000000001',
  printerKey: 'P',
  assignmentId: '00000000-0000-4000-8000-000000000003',
  agentId: '00000000-0000-4000-8000-000000000004',
}
const b = { ...a, farmId: '00000000-0000-4000-8000-000000000002' }
const s1 = '00000000-0000-4000-8000-000000000011'
const s2 = '00000000-0000-4000-8000-000000000022'
const slot = 'ams:0:0'
class Memory implements SpoolStorage {
  data = new Map<string, string>()
  getItem(key: string) {
    return this.data.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.data.set(key, value)
  }
}
const legacyKey = `openfarm.active-spool.${a.farmId}.${a.printerKey}`
const binding = { spoolId: 11, serviceId: s1 }
const envelope = {
  version: 2,
  ...a,
  slots: { [slot]: binding },
  unconfirmed: {},
}

describe('confirmed spool storage', () => {
  it('explicitly replaces reassigned and malformed records with only the target', () => {
    const storage = new Memory()
    const scope = { ...a, assignmentId: b.farmId, agentId: b.farmId }
    storage.setItem(confirmedSpoolStorageKey(a), JSON.stringify(envelope))
    expect(saveConfirmedSpool(storage, scope, slot, binding)).toEqual({
      kind: 'failure',
      reason: 'scope',
    })
    expect(removeConfirmedSpool(storage, scope, slot)).toEqual({
      kind: 'failure',
      reason: 'scope',
    })
    expect(replaceConfirmedSpool(storage, scope, 'target', binding)).toEqual({
      kind: 'saved',
      envelope: {
        version: 2,
        ...scope,
        slots: { target: binding },
        unconfirmed: {},
      },
    })
    for (const key of [confirmedSpoolStorageKey(a), legacyKey]) {
      const broken = new Memory()
      broken.setItem(key, key === legacyKey ? '{"x":0}' : '{bad')
      expect(saveConfirmedSpool(broken, a, slot, binding)).toEqual({
        kind: 'failure',
        reason: 'data',
      })
      expect(removeConfirmedSpool(broken, a, slot)).toEqual({
        kind: 'failure',
        reason: 'data',
      })
      expect(replaceConfirmedSpool(broken, a, slot, binding)).toEqual({
        kind: 'saved',
        envelope,
      })
    }
  })
  it('preserves pending legacy selections across reload and never imports legacy again', () => {
    const storage = new Memory()
    storage.setItem(legacyKey, '{"x":11,"y":12}')
    expect(saveConfirmedSpool(storage, a, 'x', binding)).toEqual({
      kind: 'saved',
      envelope: { ...envelope, slots: { x: binding }, unconfirmed: { y: 12 } },
    })
    expect(readConfirmedSpools(storage, a)).toEqual({
      kind: 'confirmed',
      envelope: { ...envelope, slots: { x: binding }, unconfirmed: { y: 12 } },
    })
    expect(removeConfirmedSpool(storage, a, 'y').kind).toBe('saved')
    expect(readConfirmedSpools(storage, a)).toEqual({
      kind: 'confirmed',
      envelope: { ...envelope, slots: { x: binding }, unconfirmed: {} },
    })
    storage.setItem(
      confirmedSpoolStorageKey(a),
      JSON.stringify({ version: 2, ...a, slots: {} }),
    )
    expect(readConfirmedSpools(storage, a)).toEqual({
      kind: 'confirmed',
      envelope: { ...envelope, slots: {}, unconfirmed: {} },
    })
  })
  it('rejects prototype keys before parsing but preserves constructor literally', () => {
    const storage = new Memory()
    for (const operation of [saveConfirmedSpool, replaceConfirmedSpool]) {
      expect(operation(storage, a, '__proto__', binding)).toEqual({
        kind: 'failure',
        reason: 'data',
      })
    }
    expect(removeConfirmedSpool(storage, a, '__proto__')).toEqual({
      kind: 'failure',
      reason: 'data',
    })
    for (const field of ['slots', 'unconfirmed']) {
      storage.setItem(
        confirmedSpoolStorageKey(a),
        JSON.stringify({
          ...envelope,
          [field]: JSON.parse('{"__proto__":11}'),
        }),
      )
      expect(readConfirmedSpools(storage, a)).toEqual({
        kind: 'invalid',
        reason: 'data',
      })
    }
    const legacy = new Memory()
    legacy.setItem(legacyKey, '{"__proto__":11}')
    expect(readConfirmedSpools(legacy, a)).toEqual({
      kind: 'invalid',
      reason: 'data',
    })
    expect(replaceConfirmedSpool(storage, a, 'constructor', binding)).toEqual({
      kind: 'saved',
      envelope: { ...envelope, slots: { constructor: binding } },
    })
    expect(readConfirmedSpools(storage, a)).toEqual({
      kind: 'confirmed',
      envelope: { ...envelope, slots: { constructor: binding } },
    })
  })

  it('bounds and validates the unconfirmed map independently', () => {
    const storage = new Memory()
    for (const unconfirmed of [
      { x: 0 },
      { x: { spoolId: 11, serviceId: s1 } },
      Object.fromEntries(Array.from({ length: 18 }, (_, i) => [String(i), 11])),
    ]) {
      storage.setItem(
        confirmedSpoolStorageKey(a),
        JSON.stringify({ ...envelope, unconfirmed }),
      )
      expect(readConfirmedSpools(storage, a)).toEqual({
        kind: 'invalid',
        reason: 'data',
      })
      expect(saveConfirmedSpool(storage, a, slot, binding)).toEqual({
        kind: 'failure',
        reason: 'data',
      })
      expect(removeConfirmedSpool(storage, a, slot)).toEqual({
        kind: 'failure',
        reason: 'data',
      })
    }
    const legacy = new Memory()
    legacy.setItem(legacyKey, '{"constructor":12}')
    expect(saveConfirmedSpool(legacy, a, slot, binding)).toEqual({
      kind: 'saved',
      envelope: { ...envelope, unconfirmed: { constructor: 12 } },
    })
    expect(readConfirmedSpools(legacy, a)).toEqual({
      kind: 'confirmed',
      envelope: { ...envelope, unconfirmed: { constructor: 12 } },
    })
  })
  it('distinguishes missing, legacy and authoritative empty v2 without touching legacy', () => {
    const storage = new Memory()
    expect(readConfirmedSpools(storage, a)).toEqual({ kind: 'absent' })
    const legacy = '{"ams:0:0":11,"other":12}'
    storage.setItem(legacyKey, legacy)
    expect(readConfirmedSpools(storage, a)).toEqual({
      kind: 'legacy-unconfirmed',
      slots: { [slot]: 11, other: 12 },
    })
    expect(removeConfirmedSpool(storage, a, slot)).toEqual({
      kind: 'saved',
      envelope: { ...envelope, slots: {}, unconfirmed: { other: 12 } },
    })
    expect(readConfirmedSpools(storage, a)).toEqual({
      kind: 'confirmed',
      envelope: { ...envelope, slots: {}, unconfirmed: { other: 12 } },
    })
    expect(storage.getItem(legacyKey)).toBe(legacy)
  })
  it('preserves other confirmed slots and farm identities, never enriching legacy', () => {
    const storage = new Memory()
    storage.setItem(legacyKey, '{"other":12}')
    expect(saveConfirmedSpool(storage, a, slot, binding).kind).toBe('saved')
    expect(
      saveConfirmedSpool(storage, a, 'other', { spoolId: 12, serviceId: s2 })
        .kind,
    ).toBe('saved')
    expect(
      saveConfirmedSpool(storage, b, slot, { spoolId: 11, serviceId: s2 }).kind,
    ).toBe('saved')
    expect(readConfirmedSpools(storage, a)).toEqual({
      kind: 'confirmed',
      envelope: {
        ...envelope,
        slots: { [slot]: binding, other: { spoolId: 12, serviceId: s2 } },
      },
    })
    expect(readConfirmedSpools(storage, b)).toEqual({
      kind: 'confirmed',
      envelope: {
        ...envelope,
        ...b,
        slots: { [slot]: { spoolId: 11, serviceId: s2 } },
      },
    })
    expect(storage.getItem(legacyKey)).toBe('{"other":12}')
  })
  it('rejects invalid v2 rather than falling back', () => {
    const storage = new Memory()
    storage.setItem(legacyKey, '{"ams:0:0":11}')
    const invalid = [
      { ...envelope, version: 3 },
      { ...envelope, farmId: b.farmId },
      { ...envelope, slots: { [slot]: { ...binding, serviceId: 'bad' } } },
      { ...envelope, slots: { '': binding } },
      { ...envelope, slots: { ['x'.repeat(33)]: binding } },
      ...[0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '11'].map((spoolId) => ({
        ...envelope,
        slots: { [slot]: { ...binding, spoolId } },
      })),
      { ...envelope, extra: true },
      {
        ...envelope,
        slots: Object.fromEntries(
          Array.from({ length: 18 }, (_, i) => [String(i), binding]),
        ),
      },
    ]
    for (const value of invalid) {
      storage.setItem(confirmedSpoolStorageKey(a), JSON.stringify(value))
      expect(readConfirmedSpools(storage, a).kind).toBe('invalid')
      expect(saveConfirmedSpool(storage, a, slot, binding).kind).toBe('failure')
    }
    storage.setItem(
      confirmedSpoolStorageKey(a),
      ' '.repeat(MAX_CONFIRMED_SPOOL_BYTES + 1),
    )
    expect(readConfirmedSpools(storage, a)).toEqual({
      kind: 'invalid',
      reason: 'data',
    })
  })
  it('rejects copied keys and changed assignment or agent without overwriting', () => {
    const storage = new Memory()
    storage.setItem(confirmedSpoolStorageKey(b), JSON.stringify(envelope))
    expect(readConfirmedSpools(storage, b)).toEqual({
      kind: 'invalid',
      reason: 'scope',
    })
    storage.setItem(confirmedSpoolStorageKey(a), JSON.stringify(envelope))
    for (const scope of [
      { ...a, assignmentId: b.farmId },
      { ...a, agentId: b.farmId },
    ]) {
      expect(readConfirmedSpools(storage, scope)).toEqual({
        kind: 'invalid',
        reason: 'scope',
      })
      expect(removeConfirmedSpool(storage, scope, slot)).toEqual({
        kind: 'failure',
        reason: 'scope',
      })
    }
    expect(storage.getItem(confirmedSpoolStorageKey(a))).toBe(
      JSON.stringify(envelope),
    )
  })
  it('removes the last confirmed slot without resurrecting legacy and checks write bounds', () => {
    const storage = new Memory()
    storage.setItem(legacyKey, '{"ams:0:0":11}')
    expect(saveConfirmedSpool(storage, a, slot, binding).kind).toBe('saved')
    expect(removeConfirmedSpool(storage, a, slot).kind).toBe('saved')
    expect(readConfirmedSpools(storage, a)).toEqual({
      kind: 'confirmed',
      envelope: { ...envelope, slots: {} },
    })
    expect(saveConfirmedSpool(storage, a, 'x'.repeat(33), binding)).toEqual({
      kind: 'failure',
      reason: 'data',
    })
    expect(
      saveConfirmedSpool(
        storage,
        { ...a, printerKey: 'x'.repeat(129) },
        slot,
        binding,
      ),
    ).toEqual({ kind: 'failure', reason: 'scope' })
    expect(storage.getItem(legacyKey)).toBe('{"ams:0:0":11}')
  })
  it('reports denied reads and writes without claiming persistence', () => {
    const deniedRead: SpoolStorage = {
      getItem() {
        throw Error('denied')
      },
      setItem() {
        throw Error('denied')
      },
    }
    expect(readConfirmedSpools(deniedRead, a)).toEqual({
      kind: 'invalid',
      reason: 'read',
    })
    expect(saveConfirmedSpool(deniedRead, a, slot, binding)).toEqual({
      kind: 'failure',
      reason: 'read',
    })
    const deniedWrite: SpoolStorage = {
      getItem() {
        return null
      },
      setItem() {
        throw Error('denied')
      },
    }
    expect(replaceConfirmedSpool(deniedWrite, a, slot, binding)).toEqual({
      kind: 'failure',
      reason: 'write',
    })
    expect(saveConfirmedSpool(deniedWrite, a, slot, binding)).toEqual({
      kind: 'failure',
      reason: 'write',
    })
  })
})
