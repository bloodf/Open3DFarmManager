// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
import { describe, expect, it } from 'vitest'
import { parseOrganizerPolygon } from '../../../packages/shared/src/orca-organizer/organizer-shape-bounds'

// Literal outputs reproduced with the pinned Package.bed.poly and Python 3.14
// (Unicode 16.0). The source file matches upstream SHA-256
// cbe5b79742bc03a9c846d574bc263681c597a5dfdab47b3dfe66d09af9cc7117.
describe('organizer Python Unicode numeric parity', () => {
  it('parses decimal scripts together with ASCII signs, exponents and underscores', () => {
    expect(parseOrganizerPolygon(['١x２', '-٣.٥x४e१', '𝟝_𝟘x.६'])).toEqual([
      [1, 2],
      [-3.5, 40],
      [50, 0.6],
    ])
  })

  it.each([
    '0x9',
    '٠x٩',
    '۰x۹',
    '߀x߉',
    '०x९',
    '০x৯',
    '੦x੯',
    '૦x૯',
    '୦x୯',
    '௦x௯',
    '౦x౯',
    '೦x೯',
    '൦x൯',
    '෦x෯',
    '๐x๙',
    '໐x໙',
    '༠x༩',
    '၀x၉',
    '႐x႙',
    '០x៩',
    '᠐x᠙',
    '᥆x᥏',
    '᧐x᧙',
    '᪀x᪉',
    '᪐x᪙',
    '᭐x᭙',
    '᮰x᮹',
    '᱀x᱉',
    '᱐x᱙',
    '꘠x꘩',
    '꣐x꣙',
    '꤀x꤉',
    '꧐x꧙',
    '꧰x꧹',
    '꩐x꩙',
    '꯰x꯹',
    '０x９',
    '𐒠x𐒩',
    '𐴰x𐴹',
    '𐵀x𐵉',
    '𑁦x𑁯',
    '𑃰x𑃹',
    '𑄶x𑄿',
    '𑇐x𑇙',
    '𑋰x𑋹',
    '𑑐x𑑙',
    '𑓐x𑓙',
    '𑙐x𑙙',
    '𑛀x𑛉',
    '𑛐x𑛙',
    '𑛚x𑛣',
    '𑜰x𑜹',
    '𑣠x𑣩',
    '𑥐x𑥙',
    '𑯰x𑯹',
    '𑱐x𑱙',
    '𑵐x𑵙',
    '𑶠x𑶩',
    '𑽐x𑽙',
    '𖄰x𖄹',
    '𖩠x𖩩',
    '𖫀x𖫉',
    '𖭐x𖭙',
    '𖵰x𖵹',
    '𜳰x𜳹',
    '𝟎x𝟗',
    '𝟘x𝟡',
    '𝟢x𝟫',
    '𝟬x𝟵',
    '𝟶x𝟿',
    '𞅀x𞅉',
    '𞋰x𞋹',
    '𞓰x𞓹',
    '𞗱x𞗺',
    '𞥐x𞥙',
    '🯰x🯹',
  ])('maps the Unicode 16 decimal block %s without merging points', (point) => {
    expect(parseOrganizerPolygon([point, point, point])).toEqual([
      [0, 9],
      [0, 9],
      [0, 9],
    ])
  })

  it('keeps repeated numeric values and every mathematical digit style in order', () => {
    expect(
      parseOrganizerPolygon(['0x9', '𝟎x𝟗', '𝟘x𝟡', '𝟢x𝟫', '𝟬x𝟵', '𝟶x𝟿']),
    ).toEqual([
      [0, 9],
      [0, 9],
      [0, 9],
      [0, 9],
      [0, 9],
      [0, 9],
    ])
  })

  it('accepts Python float whitespace and preserves signed zero and overflow', () => {
    expect(
      parseOrganizerPolygon([
        '\u0085١x２\u0085',
        '\u2007+٣.٥x४e-१\u3000',
        '-０x０',
      ]),
    ).toEqual([
      [1, 2],
      [3.5, 0.4],
      [-0, 0],
    ])
    expect(
      parseOrganizerPolygon(['１e９９９x-١e٩٩٩', 'nanx-INF', '+Infinityx0']),
    ).toEqual([
      [Infinity, -Infinity],
      [NaN, -Infinity],
      [Infinity, 0],
    ])
  })

  it.each([
    '²',
    '①',
    '½',
    '一',
    'ＮａＮ',
    '∞',
    '−１',
    '１．２',
    '１＿２',
    '١__٢',
    '_١',
    '١_',
    '١e',
    '١e_٢',
    '١.٢.٣',
    '',
    '\ufeff1',
    '\u001c1',
    '1\u00852',
    '1\u200b',
    '\ud800',
  ])(
    'refuses the same malformed or nondecimal coordinate as Python: %j',
    (coordinate) => {
      expect(() =>
        parseOrganizerPolygon([`${coordinate}x0`, '0x0', '1x1']),
      ).toThrow('Invalid polygon coordinate')
    },
  )

  it('parses before deciding whether a polygon exists and recovers after refusal', () => {
    expect(parseOrganizerPolygon(undefined)).toBeNull()
    expect(parseOrganizerPolygon(null)).toBeNull()
    expect(parseOrganizerPolygon([])).toBeNull()
    expect(parseOrganizerPolygon(['١x２', '٣x४'])).toBeNull()
    expect(() => parseOrganizerPolygon(['١x'])).toThrow(
      'Invalid polygon coordinate',
    )
    expect(parseOrganizerPolygon(['١x２', '٣x४', '٥x६'])).toEqual([
      [1, 2],
      [3, 4],
      [5, 6],
    ])
    expect(() => parseOrganizerPolygon(['²x0'])).toThrow(
      'Invalid polygon coordinate',
    )
    expect(parseOrganizerPolygon(['١x２', '٣x४', '٥x६'])).toEqual([
      [1, 2],
      [3, 4],
      [5, 6],
    ])
  })

  it('accepts the documented resource boundaries and refuses the next input size', () => {
    expect(
      parseOrganizerPolygon(['0'.repeat(4094) + 'x1', '0x0', '1x1']),
    ).toEqual([
      [0, 1],
      [0, 0],
      [1, 1],
    ])
    expect(() =>
      parseOrganizerPolygon(['0'.repeat(4095) + 'x1', '0x0', '1x1']),
    ).toThrow('Polygon point exceeds 4096 characters')
    const points = Array<string>(4096).fill('١x２')
    const parsed = parseOrganizerPolygon(points)
    expect(parsed?.length).toBe(4096)
    expect(parsed?.[0]).toEqual([1, 2])
    expect(parsed?.[4095]).toEqual([1, 2])
    expect(() => parseOrganizerPolygon([...points, '١x２'])).toThrow(
      'Polygon exceeds 4096 points',
    )
  })
})
