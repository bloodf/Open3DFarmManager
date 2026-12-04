// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  hasCutConnectors,
  instancesRigid,
} from '../../../packages/shared/src/orca-embedder/embedder-instance-transforms.ts'
import type { Matrix4 } from '../../../packages/shared/src/orca-embedder/embedder-frames.ts'

const identity: Matrix4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const rotation: Matrix4 = [0, -1, 0, 20, 1, 0, 0, -10, 0, 0, 1, 0, 0, 0, 0, 1]
const instance = (transform: Matrix4, objectId = '1') => ({
  objectId,
  transform,
})

describe('Embedder instance qualification', () => {
  it('compares only matching instances in the first instance frame', () => {
    expect(instancesRigid({ items: [] }, '1')).toBe(true)
    expect(
      instancesRigid(
        {
          items: [
            instance(identity),
            instance(rotation),
            instance(identity, '2'),
          ],
        },
        '1',
      ),
    ).toBe(true)
    expect(
      instancesRigid({ items: [instance(rotation), instance(identity)] }, '1'),
    ).toBe(true)
    expect(
      instancesRigid(
        {
          items: [
            instance(identity),
            instance([2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
          ],
        },
        '1',
      ),
    ).toBe(false)
  })
  it('uses strict Z tolerance and rejects a singular first transform', () => {
    expect(
      instancesRigid(
        {
          items: [
            instance(identity),
            instance([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0.0000009, 0, 0, 0, 1]),
          ],
        },
        '1',
      ),
    ).toBe(true)
    expect(
      instancesRigid(
        {
          items: [
            instance(identity),
            instance([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0.000001, 0, 0, 0, 1]),
          ],
        },
        '1',
      ),
    ).toBe(false)
    expect(() =>
      instancesRigid(
        { items: [instance([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])] },
        '1',
      ),
    ).toThrow('singular matrix')
  })
  it('uses object indexes and preserves unknown objects as errors', () => {
    const state = {
      objects: new Map([
        ['a', { index: 2 }],
        ['b', { index: 1 }],
      ]),
      cut: new Set([2]),
    }
    expect(hasCutConnectors(state, 'a')).toBe(true)
    expect(hasCutConnectors(state, 'b')).toBe(false)
    expect(() => hasCutConnectors(state, 'missing')).toThrow(
      'Unknown object: missing',
    )
  })
})
