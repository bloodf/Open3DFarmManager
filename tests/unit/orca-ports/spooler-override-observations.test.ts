// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  observationKeys,
  overrideName,
  overridesAsMatches,
  resolveObservation,
  resolveScopedObservation,
  toolheadKeys,
} from '../../../packages/shared/src/orca-spooler/spooler-override-observations'

describe('Spooler override observations', () => {
  it('orders observation keys and preserves source material spacing', () => {
    expect(
      observationKeys({
        spoolId: 0,
        uid: ' AbC ',
        sku: ' S-1 ',
        vendor: 'Acme',
        material: 'PLA',
        subtype: 'Silk',
      }),
    ).toEqual([
      'spool:0',
      'tag:abc',
      'sku:s-1',
      'mat:acme|pla|silk',
      'mat:acme|pla|',
    ])
    expect(observationKeys({ uid: ' ', material: ' ' })).toEqual([])
    expect(
      toolheadKeys(
        { vendor: 'Head', type: 'PETG' },
        { manufacturer: 'Tag', type: 'PLA' },
      ),
    ).toEqual(['mat:tag|pla|'])
  })
  it('selects the first existing pin and keeps preset names exact', () => {
    const pins = {
      ' UID:ABC ': 'Missing',
      'sku:S1': 'SKU preset',
      'acme|pla|silk': 'Material preset',
    }
    expect(
      overrideName(
        ['SKU preset', 'Material preset'],
        { vendor: 'Acme', type: 'PLA', sub_type: 'Silk' },
        { uid: 'abc', sku: 's1' },
        pins,
      ),
    ).toBe('SKU preset')
    expect(overrideName(['sku preset'], {}, { uid: 'abc' }, pins)).toBeNull()
  })
  it('converts only supported legacy keys and valid names in input order', () => {
    expect({
      ...overridesAsMatches({
        ' UID:ABC ': ' A ',
        'SKU:X': ' B ',
        'Acme|PLA|': ' C ',
        'uid:': 'ignored',
        bad: 'ignored',
        'sku:y': 3,
      }),
    }).toEqual({ 'tag:abc': 'A', 'sku:x': 'B', 'mat:acme|pla|': 'C' })
  })
  it('retains exact source, printer and tool identities and refuses missing identities and excessive input', () => {
    const observation = {
      sourceId: 'source',
      printerId: 'printer-1',
      toolId: '0',
      head: { type: 'PLA' },
      tag: { uid: 'ABC' },
    }
    expect(
      resolveObservation({
        observation,
        names: ['Pinned'],
        overrides: { 'uid:abc': 'Pinned' },
      }),
    ).toEqual({
      kind: 'resolved',
      sourceId: 'source',
      printerId: 'printer-1',
      toolId: '0',
      keys: ['tag:abc', 'mat:|pla|'],
      override: 'Pinned',
    })
    expect(
      resolveObservation({
        observation: { ...observation, printerId: 'printer-2' },
        names: [],
        overrides: {},
      }),
    ).toEqual({
      kind: 'resolved',
      sourceId: 'source',
      printerId: 'printer-2',
      toolId: '0',
      keys: ['tag:abc', 'mat:|pla|'],
      override: null,
    })
    expect(
      resolveObservation({
        observation: { ...observation, sourceId: ' ' },
        names: [],
        overrides: {},
      }),
    ).toEqual({ kind: 'refused', reason: 'missing-identity' })
    expect(
      resolveObservation({
        observation,
        names: ['x'.repeat(4097)],
        overrides: {},
      }),
    ).toEqual({ kind: 'refused', reason: 'limit-exceeded' })
  })
  it('refuses malformed snapshots instead of throwing', () => {
    expect(resolveObservation(null)).toEqual({
      kind: 'refused',
      reason: 'malformed',
    })
    expect(
      resolveObservation({
        observation: {
          sourceId: 's',
          printerId: 'p',
          toolId: '0',
          head: { type: 7 },
        },
        names: [],
        overrides: {},
      }),
    ).toEqual({ kind: 'refused', reason: 'malformed' })
    expect(
      resolveObservation({
        observation: { sourceId: 's', printerId: 'p', toolId: '0', head: {} },
        names: [4],
        overrides: {},
      }),
    ).toEqual({ kind: 'refused', reason: 'malformed' })
  })
  it('selects a snapshot by all three identities, rejecting missing and ambiguous matches', () => {
    const observation = {
      sourceId: 'source-a',
      printerId: 'printer-b',
      toolId: '0',
      head: { type: 'PLA' },
      tag: { uid: 'same' },
    }
    const snapshots = [
      {
        sourceId: 'source-a',
        printerId: 'printer-a',
        toolId: '0',
        names: ['Wrong printer'],
        overrides: { 'uid:same': 'Wrong printer' },
      },
      {
        sourceId: 'source-b',
        printerId: 'printer-b',
        toolId: '0',
        names: ['Wrong source'],
        overrides: { 'uid:same': 'Wrong source' },
      },
      {
        sourceId: 'source-a',
        printerId: 'printer-b',
        toolId: '1',
        names: ['Wrong tool'],
        overrides: { 'uid:same': 'Wrong tool' },
      },
      {
        sourceId: 'source-a',
        printerId: 'printer-b',
        toolId: '0',
        names: ['Correct'],
        overrides: { 'uid:same': 'Correct' },
      },
    ]
    expect(resolveScopedObservation({ observation, snapshots })).toEqual({
      kind: 'resolved',
      sourceId: 'source-a',
      printerId: 'printer-b',
      toolId: '0',
      keys: ['tag:same', 'mat:|pla|'],
      override: 'Correct',
    })
    expect(
      resolveScopedObservation({
        observation,
        snapshots: snapshots.slice(0, 3),
      }),
    ).toEqual({ kind: 'refused', reason: 'snapshot-not-found' })
    expect(
      resolveScopedObservation({
        observation,
        snapshots: [...snapshots, snapshots[3]],
      }),
    ).toEqual({ kind: 'refused', reason: 'ambiguous-snapshot' })
  })
})
