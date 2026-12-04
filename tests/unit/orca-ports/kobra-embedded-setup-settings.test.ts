// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  readKobraEmbeddedSetup,
  serializeKobraEmbeddedSetup,
} from '../../../packages/shared/src/orca-kobra/kobra-embedded-setup-settings'

const bytes = (text: string) => new TextEncoder().encode(text)

describe('embedded Kobra setup', () => {
  it('serializes source choices with sorted keys and ASCII escapes', () => {
    expect(
      serializeKobraEmbeddedSetup({
        trays: [2, 0],
        name: 'ação',
        id: 'abc',
        auto_leveling: true,
      }),
    ).toEqual({
      kind: 'serialized',
      line: '; kobracontrol_setup = {"auto_leveling":true,"id":"abc","name":"a\\u00e7\\u00e3o","trays":[2,0]}\n',
    })
  })
  it('reads the last exact marker and leaves the supplied G-code untouched', () => {
    const input = bytes(
      'G1 X1\r\n; kobracontrol_setup = {"id":"first"}\nG1 X2\n; kobracontrol_setup = {"id":"second","trays":[1,0]}\n; end',
    )
    const before = input.slice()
    expect(readKobraEmbeddedSetup(input)).toEqual({
      kind: 'found',
      setup: { id: 'second', trays: [1, 0] },
    })
    expect(input).toEqual(before)
  })
  it('distinguishes absent, malformed and non-object payloads', () => {
    expect(
      readKobraEmbeddedSetup(bytes('; kobracontrol_setup={"id":"x"}\n')),
    ).toEqual({ kind: 'absent' })
    expect(
      readKobraEmbeddedSetup(bytes('; kobracontrol_setup = {oops}\n')),
    ).toEqual({ kind: 'malformed' })
    expect(
      readKobraEmbeddedSetup(bytes('; kobracontrol_setup = []\n')),
    ).toEqual({ kind: 'malformed' })
    expect(
      readKobraEmbeddedSetup(
        bytes(
          '; kobracontrol_setup = {"id":"ok"}\n; kobracontrol_setup = broken',
        ),
      ),
    ).toEqual({ kind: 'malformed' })
  })
  it('handles identity-like keys without prototype collisions', () => {
    expect(
      readKobraEmbeddedSetup(
        bytes(
          '; kobracontrol_setup = {"__proto__":{"id":"x"},"constructor":"y"}\n',
        ),
      ),
    ).toEqual({
      kind: 'found',
      setup: JSON.parse('{"__proto__":{"id":"x"},"constructor":"y"}'),
    })
  })
  it('refuses oversized snapshots and unsupported numeric values', () => {
    expect(readKobraEmbeddedSetup(new Uint8Array(65537))).toEqual({
      kind: 'refused',
      reason: 'input-too-large',
    })
    expect(
      readKobraEmbeddedSetup(bytes('; kobracontrol_setup = {"weight":1.5}\n')),
    ).toEqual({ kind: 'refused', reason: 'unsupported-value' })
    expect(serializeKobraEmbeddedSetup({ id: 'x'.repeat(65536) })).toEqual({
      kind: 'refused',
      reason: 'input-too-large',
    })
  })
})
