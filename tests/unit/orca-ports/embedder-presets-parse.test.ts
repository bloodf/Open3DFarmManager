// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/presets.py.
import { describe, expect, it } from 'vitest'
import {
  cleanUserPresets,
  parseUser,
  resolve,
} from '../../../packages/shared/src/orca-embedder/embedder-presets-parse'

const disc = {
  id: 'user-a',
  name: '  My   magnet ',
  kind: 'magnet',
  shape: 'disc',
  d: 5,
  t: 2,
}
const normalized = {
  id: 'user-a',
  name: 'My magnet',
  kind: 'magnet',
  shape: 'disc',
  d: 5,
  t: 2,
  builtin: false,
}

describe('embedder preset parsing', () => {
  it('normalizes user presets and retains dimensions', () => {
    const p = parseUser(disc)
    expect(p.as_dict()).toEqual(normalized)
    expect([p.l, p.w, p.d, p.t, p.builtin]).toEqual([5, 5, 5, 2, false])
    expect(
      parseUser({
        name: 'x',
        kind: 'nut',
        shape: 'block',
        l: 300,
        w: 1,
        t: 0.1,
      }).id,
    ).toMatch(/^user-[0-9a-f]{8}$/)
  })
  it('rejects malformed values in upstream order', () => {
    expect(() => parseUser(null)).toThrow('a preset must be an object')
    expect(() => parseUser({ ...disc, name: '' })).toThrow(
      'the name must have 1 to 40 characters',
    )
    expect(() => parseUser({ ...disc, id: 'bad' })).toThrow(
      'user preset ids start with user-',
    )
    expect(() => parseUser({ ...disc, kind: 'other' })).toThrow(
      'kind must be magnet, nfc or nut',
    )
    expect(() => parseUser({ ...disc, shape: 'other' })).toThrow(
      'shape must be disc or block',
    )
    for (const d of [0, 301, true, NaN, Infinity])
      expect(() => parseUser({ ...disc, d })).toThrow()
  })
  it('cleans invalid and duplicate entries and limits results', () => {
    expect(cleanUserPresets({})).toBeNull()
    expect(cleanUserPresets([null, disc, disc, { ...disc, d: 0 }])).toEqual([
      normalized,
    ])
    expect(
      cleanUserPresets(
        Array.from({ length: 201 }, (_, i) => ({ ...disc, id: `user-${i}` })),
      )?.length,
    ).toBe(200)
  })
  it('resolves custom first, builtins, users and errors', () => {
    expect(resolve({ preset: 'nfc-card' }, []).as_dict()).toEqual({
      id: 'nfc-card',
      name: 'NFC card',
      kind: 'nfc',
      shape: 'block',
      l: 85.6,
      w: 54,
      t: 0.9,
      builtin: true,
    })
    expect(resolve({ preset: 'user-a' }, [disc]).as_dict()).toEqual(normalized)
    expect(
      resolve(
        {
          preset: 'nfc-card',
          custom: { kind: 'nut', shape: 'disc', d: 5.5, t: 2.4 },
        },
        [],
      ).as_dict(),
    ).toEqual({
      id: 'custom',
      name: '5.5x2.4 nut',
      kind: 'nut',
      shape: 'disc',
      d: 5.5,
      t: 2.4,
      builtin: false,
    })
    expect(() => resolve({}, [])).toThrow(
      'name a preset or give custom dimensions',
    )
    expect(() => resolve({ preset: 'missing' }, [])).toThrow('missing')
    expect(() => resolve({ preset: 'user-a' }, [{ ...disc, t: 0 }])).toThrow(
      't must be between 0 and 300 mm',
    )
  })
})
