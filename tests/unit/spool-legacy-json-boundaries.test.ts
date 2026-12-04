import { describe, expect, it } from 'vitest'
import {
  pyJsonDecodeError,
  pyJsonDumps,
} from '../../apps/farm/server/utils/spool-library/legacy-api/py-json.ts'

// Expected strings are what CPython's `json` module answers for the same input.
const decodeText = (input: string) => pyJsonDecodeError(input)?.text

describe('Python JSON decode error offsets', () => {
  // Python indexes a str by code point; an astral character counts once.
  it.each([
    ['["😀",\u0001', 'Expecting value: line 1 column 6 (char 5)'],
    ['{"😀":8', "Expecting ',' delimiter: line 1 column 7 (char 6)"],
    ['{"a😀" 1}', "Expecting ':' delimiter: line 1 column 7 (char 6)"],
    [
      '["😀",{',
      'Expecting property name enclosed in double quotes: line 1 column 7 (char 6)',
    ],
    ['"😀\u0001"', 'Invalid control character at: line 1 column 3 (char 2)'],
    ['"😀\\x"', 'Invalid \\escape: line 1 column 3 (char 2)'],
    ['"😀\\uZZZZ"', 'Invalid \\uXXXX escape: line 1 column 4 (char 3)'],
    ['["😀","', 'Unterminated string starting at: line 1 column 6 (char 5)'],
    ['"😀"-', 'Extra data: line 1 column 4 (char 3)'],
  ])('counts code points in %j', (input, text) => {
    expect(decodeText(input)).toBe(text)
  })

  it('counts code points on both sides of a line break', () => {
    expect(decodeText('["😀😀",\n"😀", x]')).toBe(
      'Expecting value: line 2 column 6 (char 12)',
    )
  })

  it('counts a combining sequence and a lone surrogate per code point', () => {
    expect(decodeText('"é" x')).toBe('Extra data: line 1 column 6 (char 5)')
    expect(decodeText('"\ud800\udbff" x')).toBe(
      'Extra data: line 1 column 6 (char 5)',
    )
  })

  it('only treats a line feed as a line break', () => {
    expect(decodeText('[\r\n\t1,\r x]')).toBe(
      'Expecting value: line 2 column 6 (char 8)',
    )
  })
})

describe('Python JSON \\uXXXX escapes at the end of the document', () => {
  // CPython rejects the escape when nothing follows its four hex digits.
  it.each([
    ['"\\u0041', 'Invalid \\uXXXX escape: line 1 column 3 (char 2)'],
    ['"\\ud83d', 'Invalid \\uXXXX escape: line 1 column 3 (char 2)'],
    ['"\\ud83d\\ude00', 'Invalid \\uXXXX escape: line 1 column 9 (char 8)'],
    ['["😀\\u0041', 'Invalid \\uXXXX escape: line 1 column 5 (char 4)'],
    ['"\\u004', 'Invalid \\uXXXX escape: line 1 column 3 (char 2)'],
  ])('rejects the escape in %j', (input, text) => {
    expect(decodeText(input)).toBe(text)
  })

  it('reports the open string once anything follows the escape', () => {
    expect(decodeText('"\\u0041x')).toBe(
      'Unterminated string starting at: line 1 column 1 (char 0)',
    )
    expect(pyJsonDecodeError('"\\u0041"')).toBeNull()
  })
})

describe('Python JSON invalid and unusual text', () => {
  it('rejects every raw C0 control character inside a string', () => {
    for (let code = 0; code < 0x20; code++)
      expect(pyJsonDecodeError(`"a${String.fromCharCode(code)}"`)).toEqual({
        msg: 'Invalid control character at',
        text: 'Invalid control character at: line 1 column 3 (char 2)',
      })
  })

  it('accepts DEL, line separators, noncharacters and lone surrogates', () => {
    for (const ch of ['\u007f', ' ', ' ', '￿', '\ud800'])
      expect(pyJsonDecodeError(`"${ch}"`)).toBeNull()
    expect(pyJsonDecodeError('"\\udc00"')).toBeNull()
  })

  it('does not treat other Unicode spaces as JSON whitespace', () => {
    for (const ch of ['\u000b', '\u000c', ' ', ' '])
      expect(decodeText(`1${ch}`)).toBe('Extra data: line 1 column 2 (char 1)')
  })
})

describe('Python json.dumps serialization boundaries', () => {
  it('escapes everything outside printable ASCII', () => {
    expect(pyJsonDumps(' ~"\\/')).toBe('" ~\\"\\\\/"')
    expect(pyJsonDumps('\u0000\b\t\n\u000b\f\r\u001f')).toBe(
      '"\\u0000\\b\\t\\n\\u000b\\f\\r\\u001f"',
    )
    expect(pyJsonDumps('\u007f\u0080é ￿')).toBe(
      '"\\u007f\\u0080\\u00e9\\u2028\\uffff"',
    )
  })

  it('writes astral characters and lone surrogates as UTF-16 escapes', () => {
    expect(pyJsonDumps('😀\u{10ffff}')).toBe('"\\ud83d\\ude00\\udbff\\udfff"')
    expect(pyJsonDumps('\udc00\ud800')).toBe('"\\udc00\\ud800"')
  })

  it('escapes keys and keeps default separators when nested or empty', () => {
    expect(pyJsonDumps({ 'é\n': [[], {}, null, true, false, 0, -1] })).toBe(
      '{"\\u00e9\\n": [[], {}, null, true, false, 0, -1]}',
    )
  })
})
