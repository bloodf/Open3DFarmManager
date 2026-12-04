// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  GCODE_WINDOW_HEAD_READ_MAX,
  GCODE_WINDOW_MAX_CHUNKS,
  extractGcodeWindows,
  gcodeWindowSnapshotFromContent,
  type GcodeWindowsInput,
} from '../../../packages/shared/src/orca-calculator/calculator-gcode-windows.ts'

// Fixture bytes mirror the inputs fed to the source read_gcode_parts; every
// expected value below was printed by the source at the pinned commit.
const ascii = (text: string): Uint8Array => new TextEncoder().encode(text)
const EURO = Uint8Array.of(0xe2, 0x82, 0xac)
const pad = (n: number): Uint8Array => {
  const line = ascii('G1 X1 Y1\n')
  const out = new Uint8Array(n)
  for (let i = 0; i < n; i += 1) out[i] = line[i % line.length] ?? 0
  return out
}
const cat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
const sha = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex')
const fffd = (text: string): number => text.split('�').length - 1

const fromContent = (...chunks: Uint8Array[]): GcodeWindowsInput => {
  const snapshot = gcodeWindowSnapshotFromContent(chunks)
  if (snapshot === null) throw new Error('fixture snapshot refused')
  return snapshot
}
const ok = (input: GcodeWindowsInput) => {
  const result = extractGcodeWindows(input)
  if (!result.ok) throw new Error(`refused: ${result.reason}`)
  return result
}

type Summary = {
  len: number
  sha: string
  start: string
  end: string
  fffd: number
}
const expectSummary = (text: string, expected: Summary): void => {
  expect({
    len: text.length,
    sha: sha(text),
    start: text.slice(0, 24),
    end: text.slice(-24),
    fffd: fffd(text),
  }).toEqual(expected)
}

const ORCA_SHORT = ascii(
  '; HEADER_BLOCK_START\n; total layer number: 2\n; HEADER_BLOCK_END\nG1 X1\n; CONFIG_BLOCK_START\n; layer_height = 0.2\n; CONFIG_BLOCK_END\n',
)
const BOM_BAD = cat(
  Uint8Array.of(0xef, 0xbb, 0xbf),
  ascii('; HEADER_BLOCK_START\n'),
  Uint8Array.of(0xff),
  ascii(' caf'),
  Uint8Array.of(0xc3, 0xa9),
  ascii(' '),
  Uint8Array.of(0xe2, 0x82),
  ascii('\n; HEADER_BLOCK_END\n'),
)
const BAMBU_EXT = cat(
  ascii('; HEADER_BLOCK_START\n; HEADER_BLOCK_END\n; CONFIG_BLOCK_START\n'),
  pad(6000),
  ascii('; CONFIG_BLOCK_END\nG28\n'),
  pad(300000),
)
const SPLIT_MARKER = cat(
  ascii('; CONFIG_BLOCK_START\n'),
  pad(4096 - 21 - 8),
  ascii('; CONFIG_BLOCK_END\nG28\n'),
  pad(70000),
)
const EXEC_STOP = cat(ascii('; EXECUTABLE_BLOCK_START\n'), pad(10000))
const ORCA_HEADER_STOP = cat(
  ascii('; HEADER_BLOCK_START\n; HEADER_BLOCK_END\n'),
  pad(10000),
  ascii('; CONFIG_BLOCK_START\n; a = 1\n; CONFIG_BLOCK_END\n'),
)
const OVERSIZED_CFG = cat(
  ascii('; CONFIG_BLOCK_START\n'),
  pad(524288 - 21 - 1),
  EURO,
  pad(300000),
)
const NO_MARKERS_BIG = cat(pad(4096 - 1), EURO, pad(800000))
const TAIL_SPLIT = cat(pad(10), EURO, pad(196608 - 2))

describe('extractGcodeWindows source parity', () => {
  it('cuts the Orca short file at the CONFIG_BLOCK_END line, keeping the whole tail', () => {
    const result = ok(fromContent(ORCA_SHORT))
    expect(result).toEqual({
      ok: true,
      head: '; HEADER_BLOCK_START\n; total layer number: 2\n; HEADER_BLOCK_END\nG1 X1\n; CONFIG_BLOCK_START\n; layer_height = 0.2\n; CONFIG_BLOCK_END',
      tail: '; HEADER_BLOCK_START\n; total layer number: 2\n; HEADER_BLOCK_END\nG1 X1\n; CONFIG_BLOCK_START\n; layer_height = 0.2\n; CONFIG_BLOCK_END\n',
      headBytesRead: 131,
    })
  })

  it('returns empty head and tail for an empty file', () => {
    expect(ok(fromContent(new Uint8Array(0)))).toEqual({
      ok: true,
      head: '',
      tail: '',
      headBytesRead: 0,
    })
  })

  it('keeps the whole text when CONFIG_BLOCK_END has no trailing newline', () => {
    const text = '; CONFIG_BLOCK_START\n; a = 1\n; CONFIG_BLOCK_END'
    expect(ok(fromContent(ascii(text)))).toEqual({
      ok: true,
      head: text,
      tail: text,
      headBytesRead: 47,
    })
  })

  it('keeps the BOM and replaces invalid and truncated UTF-8 like the source', () => {
    const expected = '﻿; HEADER_BLOCK_START\n� café �\n; HEADER_BLOCK_END\n'
    expect(ok(fromContent(BOM_BAD))).toEqual({
      ok: true,
      head: expected,
      tail: expected,
      headBytesRead: 54,
    })
  })

  it('extends a Bambu head past 4 KB up to the CONFIG_BLOCK_END line', () => {
    const result = ok(fromContent(BAMBU_EXT))
    expect(BAMBU_EXT.length).toBe(306084)
    expect(result.headBytesRead).toBe(69632)
    expectSummary(result.head, {
      len: 6079,
      sha: '09b1e3a41bae7d6e93187d94e03603a9829f54fb1b90f89aefc07e82652bd6eb',
      start: '; HEADER_BLOCK_START\n; H',
      end: 'G1 X1 ; CONFIG_BLOCK_END',
      fffd: 0,
    })
    expectSummary(result.tail, {
      len: 196608,
      sha: '459700c5e0646043a5e2aa85dcf8e5ef00ad3449d6be8a0f8b4dc052f5a2fd70',
      start: 'G1 X1 Y1\nG1 X1 Y1\nG1 X1 ',
      end: 'Y1\nG1 X1 Y1\nG1 X1 Y1\nG1 ',
      fffd: 0,
    })
  })

  it('finds a CONFIG_BLOCK_END marker split across the 4 KB read boundary', () => {
    const result = ok(fromContent(SPLIT_MARKER))
    expect(result.headBytesRead).toBe(69632)
    expectSummary(result.head, {
      len: 4106,
      sha: 'df3be3cbdeebb2c00ce7aa61a8786b7f3a60ec237e780a05db6935c8118f6e26',
      start: '; CONFIG_BLOCK_START\nG1 ',
      end: ' X1 Y1; CONFIG_BLOCK_END',
      fffd: 0,
    })
    expectSummary(result.tail, {
      len: 74111,
      sha: 'c928b1f4d8041c8425cc6321069e339b13b514d5f190649b7cf58de749705d36',
      start: '; CONFIG_BLOCK_START\nG1 ',
      end: '1 X1 Y1\nG1 X1 Y1\nG1 X1 Y',
      fffd: 0,
    })
  })

  it('stops at 4 KB on EXECUTABLE_BLOCK_START and on an Orca header without config', () => {
    const exec = ok(fromContent(EXEC_STOP))
    expect(exec.headBytesRead).toBe(4096)
    expectSummary(exec.head, {
      len: 4096,
      sha: '9aaf596bc6215f41c75732db32d0f1c04e262b3a11cd9b266e840a1924bbbf28',
      start: '; EXECUTABLE_BLOCK_START',
      end: 'Y1\nG1 X1 Y1\nG1 X1 Y1\nG1 ',
      fffd: 0,
    })
    expectSummary(exec.tail, {
      len: 10025,
      sha: '1ce281bf0144301349c6d1edaf59791beb7690f764d7cd60e4e05440a02251e9',
      start: '; EXECUTABLE_BLOCK_START',
      end: '1 Y1\nG1 X1 Y1\nG1 X1 Y1\nG',
      fffd: 0,
    })

    const orca = ok(fromContent(ORCA_HEADER_STOP))
    expect(orca.headBytesRead).toBe(4096)
    expectSummary(orca.head, {
      len: 4096,
      sha: '23e66f61d69c0fb7d4dbdd7c16f32ed470cb4c2dd4a083f47e0d16867fa1c4c7',
      start: '; HEADER_BLOCK_START\n; H',
      end: 'G1 X1 Y1\nG1 X1 Y1\nG1 X1 ',
      fffd: 0,
    })
    expectSummary(orca.tail, {
      len: 10088,
      sha: '22892eba3a1b5c1c39167ecb722001d96d1c551829cc121d0491092633fba30a',
      start: '; HEADER_BLOCK_START\n; H',
      end: ' = 1\n; CONFIG_BLOCK_END\n',
      fffd: 0,
    })
  })

  it('truncates an oversized config head at 512 KB, splitting a multibyte character', () => {
    const result = ok(fromContent(OVERSIZED_CFG))
    expect(result.headBytesRead).toBe(528384)
    expectSummary(result.head, {
      len: 524288,
      sha: 'b31d84e8e7d9cf2c9ee39f02c07cd6c6d36b7cc312268e3067f15974d61645a9',
      start: '; CONFIG_BLOCK_START\nG1 ',
      end: ' X1 Y1\nG1 X1 Y1\nG1 X1 Y�',
      fffd: 1,
    })
    expectSummary(result.tail, {
      len: 196608,
      sha: '459700c5e0646043a5e2aa85dcf8e5ef00ad3449d6be8a0f8b4dc052f5a2fd70',
      start: 'G1 X1 Y1\nG1 X1 Y1\nG1 X1 ',
      end: 'Y1\nG1 X1 Y1\nG1 X1 Y1\nG1 ',
      fffd: 0,
    })
  })

  it('keeps a multibyte character that straddles the first 4 KB read', () => {
    const result = ok(fromContent(NO_MARKERS_BIG))
    expect(result.headBytesRead).toBe(528384)
    expectSummary(result.head, {
      len: 524286,
      sha: 'ba098e8a922ddfcd0a4fa7daed5606243b864277686a1aa322bb2fa9cabb6088',
      start: 'G1 X1 Y1\nG1 X1 Y1\nG1 X1 ',
      end: ' X1 Y1\nG1 X1 Y1\nG1 X1 Y1',
      fffd: 0,
    })
    expect(result.head.indexOf('€')).toBe(4095)
    expectSummary(result.tail, {
      len: 196608,
      sha: '9f3741049c97def9593ef3fe0915ecc0db87098207de52ed207fd86cfff1ac3b',
      start: ' Y1\nG1 X1 Y1\nG1 X1 Y1\nG1',
      end: ' X1 Y1\nG1 X1 Y1\nG1 X1 Y1',
      fffd: 0,
    })
  })

  it('replaces continuation bytes when the tail window starts inside a character', () => {
    const result = ok(fromContent(TAIL_SPLIT))
    expect(result.headBytesRead).toBe(196619)
    expectSummary(result.head, {
      len: 196617,
      sha: '6145d60f46fcdbd897bfe868833567f71f925f47e2e4445c5f2eccefaebdedee',
      start: 'G1 X1 Y1\nG€G1 X1 Y1\nG1 X',
      end: '1 Y1\nG1 X1 Y1\nG1 X1 Y1\nG',
      fffd: 0,
    })
    expectSummary(result.tail, {
      len: 196608,
      sha: '369d056259ded17949905e38d1edb0c63e05a449ceb6ba7797653843e454ba64',
      start: '��G1 X1 Y1\nG1 X1 Y1\nG1 X',
      end: '1 Y1\nG1 X1 Y1\nG1 X1 Y1\nG',
      fffd: 2,
    })
  })
})

describe('extractGcodeWindows chunking, identity and order', () => {
  it('gives the same result for any chunk split, including mid-marker and mid-character', () => {
    const whole = ok(fromContent(BOM_BAD))
    const bytewise = Array.from(BOM_BAD, (byte) => Uint8Array.of(byte))
    expect(ok(fromContent(...bytewise))).toEqual(whole)
    const split = ok({
      kind: 'snapshot',
      sizeBytes: SPLIT_MARKER.length,
      headChunks: [
        SPLIT_MARKER.subarray(0, 4093),
        SPLIT_MARKER.subarray(4093, 69632),
      ],
      tailChunks: [SPLIT_MARKER.subarray(0, 100), SPLIT_MARKER.subarray(100)],
    })
    expect(split).toEqual(ok(fromContent(SPLIT_MARKER)))
  })

  it('does not mutate supplied chunks and is repeatable', () => {
    const copy = ORCA_SHORT.slice()
    const input = fromContent(copy)
    const first = extractGcodeWindows(input)
    expect(extractGcodeWindows(input)).toEqual(first)
    expect(copy).toEqual(ORCA_SHORT)
  })

  it('bounds snapshots from content to the source read windows', () => {
    const snapshot = gcodeWindowSnapshotFromContent([NO_MARKERS_BIG])
    expect(snapshot?.sizeBytes).toBe(804098)
    expect(snapshot?.headChunks[0]?.length).toBe(GCODE_WINDOW_HEAD_READ_MAX)
    expect(snapshot?.tailChunks[0]?.length).toBe(196608)
  })

  it('refuses a reordered snapshot whose head and tail disagree', () => {
    const a = ascii('; HEADER_BLOCK_START\n')
    const b = ascii('; HEADER_BLOCK_END\n')
    expect(
      extractGcodeWindows({
        kind: 'snapshot',
        sizeBytes: a.length + b.length,
        headChunks: [a, b],
        tailChunks: [b, a],
      }),
    ).toEqual({
      ok: false,
      reason: 'inconsistent-snapshot',
      message: 'O início e o final enviados do arquivo G-code não coincidem.',
    })
  })
})

describe('extractGcodeWindows refusals', () => {
  it('maps supplied read failures to the source CoreError codes', () => {
    expect(
      extractGcodeWindows({ kind: 'read-failed', code: 'missing' }),
    ).toEqual({
      ok: false,
      reason: 'missing',
      message: 'Arquivo G-code não encontrado.',
    })
    expect(
      extractGcodeWindows({ kind: 'read-failed', code: 'denied' }),
    ).toEqual({
      ok: false,
      reason: 'denied',
      message: 'Sem permissão para ler o arquivo G-code.',
    })
    expect(extractGcodeWindows({ kind: 'read-failed', code: 'io' })).toEqual({
      ok: false,
      reason: 'io',
      message: 'Não foi possível ler o arquivo G-code.',
    })
  })

  it('reports how many head bytes the source loop needs when the head is short', () => {
    const tail = BAMBU_EXT.subarray(BAMBU_EXT.length - 196608)
    expect(
      extractGcodeWindows({
        kind: 'snapshot',
        sizeBytes: BAMBU_EXT.length,
        headChunks: [BAMBU_EXT.subarray(0, 4096)],
        tailChunks: [tail],
      }),
    ).toEqual({
      ok: false,
      reason: 'head-incomplete',
      message:
        'O início do arquivo G-code está incompleto. Envie mais bytes do começo.',
      requiredHeadBytes: 69632,
    })
    expect(
      extractGcodeWindows({
        kind: 'snapshot',
        sizeBytes: EXEC_STOP.length,
        headChunks: [EXEC_STOP.subarray(0, 100)],
        tailChunks: [EXEC_STOP],
      }),
    ).toMatchObject({ reason: 'head-incomplete', requiredHeadBytes: 4096 })
  })

  it('accepts a head that covers exactly what the source loop reads', () => {
    const result = extractGcodeWindows({
      kind: 'snapshot',
      sizeBytes: EXEC_STOP.length,
      headChunks: [EXEC_STOP.subarray(0, 4096)],
      tailChunks: [EXEC_STOP],
    })
    expect(result).toMatchObject({ ok: true, headBytesRead: 4096 })
  })

  it('refuses short, oversized and malformed windows', () => {
    expect(
      extractGcodeWindows({
        kind: 'snapshot',
        sizeBytes: ORCA_SHORT.length,
        headChunks: [ORCA_SHORT],
        tailChunks: [ORCA_SHORT.subarray(1)],
      }),
    ).toMatchObject({ ok: false, reason: 'tail-incomplete' })
    expect(
      extractGcodeWindows({
        kind: 'snapshot',
        sizeBytes: NO_MARKERS_BIG.length,
        headChunks: [
          NO_MARKERS_BIG.subarray(0, GCODE_WINDOW_HEAD_READ_MAX + 1),
        ],
        tailChunks: [NO_MARKERS_BIG.subarray(NO_MARKERS_BIG.length - 196608)],
      }),
    ).toMatchObject({ ok: false, reason: 'oversized-window' })
    expect(
      extractGcodeWindows({
        kind: 'snapshot',
        sizeBytes: 3,
        headChunks: [ORCA_SHORT],
        tailChunks: [],
      }),
    ).toMatchObject({ ok: false, reason: 'invalid-snapshot' })
    expect(
      extractGcodeWindows({
        kind: 'snapshot',
        sizeBytes: -1,
        headChunks: [],
        tailChunks: [],
      }),
    ).toMatchObject({ ok: false, reason: 'invalid-snapshot' })
    expect(
      extractGcodeWindows({
        kind: 'snapshot',
        sizeBytes: 1,
        headChunks: ['x' as unknown as Uint8Array],
        tailChunks: [],
      }),
    ).toMatchObject({ ok: false, reason: 'invalid-snapshot' })
    expect(
      extractGcodeWindows(null as unknown as GcodeWindowsInput),
    ).toMatchObject({ ok: false, reason: 'invalid-snapshot' })
    const tooMany = Array.from(
      { length: GCODE_WINDOW_MAX_CHUNKS + 1 },
      () => new Uint8Array(0),
    )
    expect(gcodeWindowSnapshotFromContent(tooMany)).toBeNull()
  })
})
