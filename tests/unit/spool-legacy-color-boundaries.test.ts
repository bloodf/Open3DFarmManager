import { describe, expect, it } from 'vitest'

import {
  deltaE,
  hexToRgb,
  normalizeUid,
  rgbToLab,
  similarColorIds,
} from '../../apps/farm/server/utils/spool-library/legacy-api/color'

type Row = Parameters<typeof similarColorIds>[0][number]

const solid = (id: number, colorHex: string): Row => ({
  id,
  colorHex,
  multiColorHexes: null,
})
const multi = (id: number, multiColorHexes: string): Row => ({
  id,
  colorHex: null,
  multiColorHexes,
})
const colorless = (id: number): Row => ({
  id,
  colorHex: null,
  multiColorHexes: null,
})

const lab = (hex: string) => rgbToLab(hexToRgb(hex)!)
const distance = (query: string, own: string) => deltaE(lab(query), lab(own))
const matches = (rows: Row[], query: string, threshold: number) => {
  const ids = similarColorIds(rows, query, threshold)
  return ids && [...ids].sort((a, b) => a - b)
}

/** The next representable double below a positive finite number. */
function justBelow(value: number): number {
  const bits = new DataView(new ArrayBuffer(8))
  bits.setFloat64(0, value)
  bits.setBigUint64(0, bits.getBigUint64(0) - 1n)
  return bits.getFloat64(0)
}

describe('hexToRgb', () => {
  it.each([
    ['FF8000', [255, 128, 0]],
    ['ff8000', [255, 128, 0]],
    ['#FF8000', [255, 128, 0]],
    ['##FF8000', [255, 128, 0]],
    // Alpha and any other tail past the sixth character is never read.
    ['0000FF80', [0, 0, 255]],
    ['FF8000zz', [255, 128, 0]],
    // Upstream slices pairs, so a five character code keeps a one digit blue.
    ['ABCDE', [171, 205, 14]],
  ])('reads %j', (code, rgb) => {
    expect(hexToRgb(code)).toEqual(rgb)
  })

  it.each([
    '',
    '#',
    'F',
    'FF',
    'FFFF',
    '#F00',
    'GG0000',
    '00GG00',
    '0000GG',
    'FF  00',
    '0x0000',
    'F_0000',
    'FF00_0',
    'FF#000',
    'red',
  ])('rejects the malformed code %j', (code) => {
    expect(hexToRgb(code)).toBeNull()
  })

  // Python `int(pair, 16)` accepts a sign and surrounding space.
  it('keeps the upstream leniency within a pair', () => {
    expect(hexToRgb(' F+A-1')).toEqual([15, 10, -1])
  })
})

describe('color distance', () => {
  it('anchors black and white in Lab space', () => {
    const [black, white] = [lab('000000'), lab('FFFFFF')]
    expect(black).toEqual([0, 0, 0])
    expect(white[0]).toBeCloseTo(100, 6)
    expect(deltaE(black, white)).toBeCloseTo(100, 1)
  })

  it('is exactly zero for a color against itself', () => {
    for (const hex of ['000000', 'FFFFFF', 'FF0000', '123456'])
      expect(distance(hex, hex)).toBe(0)
  })

  it('stays finite for the signed pairs the parser lets through', () => {
    expect(distance('-1-1-1', 'FFFFFF')).toSatisfy(Number.isFinite)
  })
})

describe('similarColorIds threshold', () => {
  const rows = [solid(1, 'FF0000'), solid(2, 'EE1111'), solid(3, '0000FF')]

  it('matches only the identical color at zero', () => {
    expect(matches(rows, 'FF0000', 0)).toEqual([1])
    expect(matches(rows, '#ff0000', 0)).toEqual([1])
  })

  it('includes a color exactly on the threshold and not just past it', () => {
    const edge = distance('FF0000', 'EE1111')
    expect(edge).toBeGreaterThan(0)
    expect(matches(rows, 'FF0000', edge)).toEqual([1, 2])
    expect(matches(rows, 'FF0000', justBelow(edge))).toEqual([1])
  })

  // CIE94 weights by the first color's chroma, so the order is significant.
  it('measures from the query color, not from the stored one', () => {
    const fromQuery = distance('808080', 'FF0000')
    const fromStored = distance('FF0000', '808080')
    expect(fromQuery).toBeGreaterThan(fromStored)
    const between = (fromQuery + fromStored) / 2
    expect(matches([solid(1, 'FF0000')], '808080', between)).toEqual([])
    expect(matches([solid(1, '808080')], 'FF0000', between)).toEqual([1])
  })

  it.each([Number.NaN, -1, Number.NEGATIVE_INFINITY])(
    'matches nothing for the threshold %s',
    (threshold) => {
      expect(matches(rows, 'FF0000', threshold)).toEqual([])
    },
  )

  it('matches every colored row, and no colorless one, at infinity', () => {
    expect(
      matches([...rows, colorless(4)], 'FF0000', Number.POSITIVE_INFINITY),
    ).toEqual([1, 2, 3])
  })
})

describe('similarColorIds rows', () => {
  // Rows and expected ids from the captured Spoolman v0.27.1 responses in
  // tests/fixtures/spoolman/vendor-filament/upstream.json.
  const catalog = [
    colorless(1),
    solid(2, 'FF0000'),
    solid(3, '00FF00'),
    solid(4, '0000FF80'),
    multi(5, 'FF0000,00FF00,0000FF'),
  ]

  it.each([
    ['FF0000', 20, [2, 5]],
    ['#ee1111', 5, [2, 5]],
    ['00ff00', 100, [2, 3, 5]],
  ])('reproduces upstream for %s within %d', (query, threshold, ids) => {
    expect(matches(catalog, query, threshold)).toEqual(ids)
  })

  it('matches a multi-color row on any one of its colors, once', () => {
    const row = [multi(7, 'FF0000,FF0000,0000FF')]
    expect(matches(row, '0000FF', 0)).toEqual([7])
    expect(matches(row, 'FF0000', 0)).toEqual([7])
    expect(matches(row, '00FF00', 0)).toEqual([])
  })

  it('prefers the single color when a row carries both', () => {
    const row = [{ id: 8, colorHex: 'FF0000', multiColorHexes: '0000FF' }]
    expect(matches(row, 'FF0000', 0)).toEqual([8])
    expect(matches(row, '0000FF', 0)).toEqual([])
  })

  it.each(['', '#', 'F00', 'GG0000', 'red'])(
    'fails for the malformed query %j even with no rows',
    (query) => {
      expect(similarColorIds([], query, 20)).toBeNull()
    },
  )

  // `null` is the upstream HTTP 500; a partial result set must not leak out.
  it.each([
    ['an empty stored color', solid(2, '')],
    ['a malformed stored color', solid(2, 'GG0000')],
    ['an empty multi-color list', multi(2, '')],
    ['an unmatched list with a trailing comma', multi(2, '00FF00,')],
  ])('fails the whole search on %s', (_label, bad) => {
    expect(similarColorIds([solid(1, 'FF0000'), bad], 'FF0000', 0)).toBeNull()
  })

  it('stops reading a multi-color row at its first match', () => {
    expect(matches([multi(1, 'FF0000,GG0000')], 'FF0000', 0)).toEqual([1])
    expect(matches([multi(1, 'GG0000,FF0000')], 'FF0000', 0)).toBeNull()
  })
})

describe('normalizeUid', () => {
  const EMPTY = { error: 'A tag UID must not be empty.' }
  const TOO_LONG = { error: 'A tag UID can be at most 64 hex characters.' }
  const ODD = {
    error:
      'A tag UID must contain a whole number of bytes (an even number of hex characters).',
  }
  const notHex = (uid: string) => ({
    error: `"${uid}" is not a valid tag UID. A UID must be hexadecimal.`,
  })

  it.each([
    '04a2b3c4',
    '04:a2:b3:c4',
    '04-A2-B3-C4',
    '04.a2_b3 c4',
    ' \t04a2 b3c4\r\n',
    '0x04a2b3c4',
    '0X 04A2B3C4',
    '0:x:04a2b3c4',
  ])('normalizes %j', (uid) => {
    expect(normalizeUid(uid)).toEqual({ uid: '04A2B3C4' })
  })

  it.each(['', '   ', ':-_.', '0x', ' 0X: '])('reports %j as empty', (uid) => {
    expect(normalizeUid(uid)).toEqual(EMPTY)
  })

  it.each([
    'zz',
    'not-hex!',
    '04,a2',
    '04/a2',
    '04a2\u0000',
    '０４', // fullwidth digits
    '0x0x04', // only one prefix is removed
    '040x',
  ])('quotes the input as sent when %j is not hexadecimal', (uid) => {
    expect(normalizeUid(uid)).toEqual(notHex(uid))
  })

  it('accepts one byte and rejects half of one', () => {
    expect(normalizeUid('0a')).toEqual({ uid: '0A' })
    expect(normalizeUid('a')).toEqual(ODD)
    expect(normalizeUid('04A')).toEqual(ODD)
  })

  it('caps the normalized length at 64 characters', () => {
    const longest = 'AB'.repeat(32)
    expect(normalizeUid(longest)).toEqual({ uid: longest })
    // Separators and the prefix do not count towards the cap.
    expect(normalizeUid(`0x${'ab:'.repeat(32)}`)).toEqual({ uid: longest })
    expect(normalizeUid(`${longest}A`)).toEqual(TOO_LONG)
    expect(normalizeUid(`${longest}AB`)).toEqual(TOO_LONG)
  })

  it('reports a long non-hexadecimal value as non-hexadecimal', () => {
    const uid = 'z'.repeat(80)
    expect(normalizeUid(uid)).toEqual(notHex(uid))
  })
})
