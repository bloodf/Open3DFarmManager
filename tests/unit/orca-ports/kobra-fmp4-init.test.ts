// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import fixtures from '../../../third_party/orca-ports/kobra-fmp4-init/fixtures.json'
import {
  box,
  full,
  initSegment,
  init_segment,
  type KobraFmp4InitResult,
} from '../../../packages/shared/src/orca-kobra/kobra-fmp4-init.ts'

const hex = (value: string) => new Uint8Array(Buffer.from(value, 'hex'))
const ascii = (value: string) => new Uint8Array(Buffer.from(value, 'latin1'))

function builtHex(result: KobraFmp4InitResult): string {
  if (result.kind !== 'built') throw new Error(`Refused: ${result.reason}`)
  return Buffer.from(result.bytes).toString('hex')
}

describe('Kobra fragmented MP4 init segment', () => {
  for (const fixture of fixtures.box) {
    it(`box matches pinned Python bytes: ${fixture.kindHex}`, () => {
      expect(
        builtHex(box(hex(fixture.kindHex), ...fixture.partsHex.map(hex))),
      ).toBe(fixture.expectedHex)
    })
  }

  for (const fixture of fixtures.full) {
    it(`full matches pinned Python bytes: v${fixture.version} f${fixture.flags}`, () => {
      const result = full(
        hex(fixture.kindHex),
        fixture.version,
        fixture.flags,
        ...fixture.partsHex.map(hex),
      )
      expect(builtHex(result)).toBe(fixture.expectedHex)
    })
  }

  for (const fixture of fixtures.init) {
    it(`init_segment matches pinned Python bytes: ${fixture.name}`, () => {
      const avcc = hex(fixture.avccHex)
      const result = initSegment(avcc, fixture.width, fixture.height)
      expect(builtHex(result)).toBe(fixture.expectedHex)
      expect(builtHex(init_segment(avcc, fixture.width, fixture.height))).toBe(
        fixture.expectedHex,
      )
    })
  }

  it('literal small-box encodings from the source layout', () => {
    expect(builtHex(box(ascii('free')))).toBe('0000000866726565')
    expect(builtHex(full(ascii('url '), 0, 1))).toBe('0000000c75726c2000000001')
  })

  it('copies the kind as given, like the source, without a length check', () => {
    expect(builtHex(box(ascii('ab'), hex('ff')))).toBe('000000096162ff')
  })

  it('refuses full headers the source struct rejects', () => {
    // Pinned Python raises struct.error for each of these (see fixtures.errors).
    const refused = { kind: 'refused', reason: 'invalid-full-header' }
    expect(full(ascii('test'), 256, 0)).toEqual(refused)
    expect(full(ascii('test'), 0, -1)).toEqual(refused)
    expect(full(ascii('test'), -1, 0)).toEqual(refused)
    expect(full(ascii('test'), 0, 2 ** 32)).toEqual(refused)
    expect(full(ascii('test'), 0.5, 0)).toEqual(refused)
    expect(full(ascii('test'), 0, Number.NaN)).toEqual(refused)
    expect(fixtures.errors.slice(0, 4).every((e) => e.raised === 'error')).toBe(
      true,
    )
  })

  it('refuses dimensions outside uint16, as the source struct does', () => {
    const refused = { kind: 'refused', reason: 'invalid-dimensions' }
    expect(initSegment(new Uint8Array(), 65536, 16)).toEqual(refused)
    expect(initSegment(new Uint8Array(), 16, -1)).toEqual(refused)
    expect(initSegment(new Uint8Array(), 16.5, 16)).toEqual(refused)
    expect(fixtures.errors.slice(4).every((e) => e.raised === 'error')).toBe(
      true,
    )
  })

  it('accepts the 0 and 65535 dimension boundaries', () => {
    expect(initSegment(new Uint8Array(), 0, 0).kind).toBe('built')
    expect(initSegment(new Uint8Array(), 65535, 65535).kind).toBe('built')
  })

  it('refuses non-byte inputs and avcC beyond the source 4 MiB tag ceiling', () => {
    expect(initSegment('01' as unknown as Uint8Array, 16, 16)).toEqual({
      kind: 'refused',
      reason: 'invalid-avcc',
    })
    expect(initSegment(new Uint8Array(4 * 1024 * 1024 + 1), 16, 16)).toEqual({
      kind: 'refused',
      reason: 'avcc-too-large',
    })
    expect(initSegment(new Uint8Array(4 * 1024 * 1024), 16, 16).kind).toBe(
      'built',
    )
    expect(box(ascii('free'), 'x' as unknown as Uint8Array)).toEqual({
      kind: 'refused',
      reason: 'invalid-box',
    })
    expect(box(null as unknown as Uint8Array)).toEqual({
      kind: 'refused',
      reason: 'invalid-box',
    })
  })
})
