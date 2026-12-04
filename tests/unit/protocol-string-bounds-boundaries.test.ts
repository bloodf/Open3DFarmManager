import { describe, expect, test } from 'vitest'
import {
  ApiRefusalMessage,
  decodeApiEnvelopeResultFrame,
  encodeApiEnvelopeResultFrame,
} from '../../packages/farm-protocol/src/api-envelope.ts'
import {
  decodePauseChannelFrame,
  encodePauseChannelFrame,
  PauseRefusalMessage,
} from '../../packages/farm-protocol/src/pause-channel.ts'
import {
  boundPrinterString,
  isWellFormedJsonString,
  PRINTER_STRING_MAX_UNITS,
} from '../../packages/farm-protocol/src/string-bounds.ts'

const ID = '74e94848-1f73-4ffe-9d5b-8bc14f672b0a'

const loneSurrogates = [
  ['a lone high surrogate', 'a\ud800'],
  ['a lone low surrogate', '\udc00a'],
  ['a reversed surrogate pair', '\udc00\ud800'],
  ['a lone surrogate after a valid pair', '🚀\ud83d'],
] as const

const apiRefusal = {
  v: 1,
  t: 'api-envelope.result',
  cmd_id: ID,
  outcome: 'refused',
  refusal_code: 'not-ready',
  at: 1,
} as const

const pauseRefusal = {
  v: 1,
  t: 'control.result',
  transport_id: ID,
  seq: 1,
  command_id: ID,
  outcome: 'rejected',
} as const

describe('printer string bound', () => {
  test.each([
    ['ascii at the limit', 'a'.repeat(128), 'a'.repeat(128)],
    ['ascii over the limit', 'a'.repeat(129), 'a'.repeat(128)],
    [
      'astral ending on the limit',
      'a'.repeat(126) + '🚀b',
      'a'.repeat(126) + '🚀',
    ],
    ['astral straddling the limit', 'a'.repeat(127) + '🚀b', 'a'.repeat(127)],
  ])('keeps whole code points: %s', (_, input, expected) => {
    expect(boundPrinterString(input)).toBe(expected)
  })

  test('a caller limit can only narrow the wire limit', () => {
    const long = 'a'.repeat(300)
    expect(boundPrinterString(long, 1000)).toHaveLength(
      PRINTER_STRING_MAX_UNITS,
    )
    expect(boundPrinterString(long, 64)).toHaveLength(64)
    expect(boundPrinterString('🚀', 1)).toBe('')
    expect(boundPrinterString(long, 0)).toBe('')
  })

  test('replaces ill-formed units without exceeding the limit', () => {
    expect(boundPrinterString('a\ud800b\udc00')).toBe('a�b�')
    const bounded = boundPrinterString('a'.repeat(127) + '\ud800tail')
    expect(bounded).toBe('a'.repeat(127) + '�')
    expect(isWellFormedJsonString(bounded)).toBe(true)
  })

  test('does not rewrite well-formed text', () => {
    const text = 'peça\tn.º 1\n é 👩‍🔧 �'
    expect(boundPrinterString(text)).toBe(text)
  })
})

describe('well-formed JSON string', () => {
  test.each(loneSurrogates)('refuses %s', (_, value) => {
    expect(isWellFormedJsonString(value)).toBe(false)
  })

  test('judges only surrogate pairing, not control or noncharacters', () => {
    for (const value of ['', '🚀', '\0', '\u007f', '￿', '\u{10ffff}'])
      expect(isWellFormedJsonString(value)).toBe(true)
  })
})

describe('refusal text at the wire boundary', () => {
  const kept = 'Impressora ocupada:\tpeça 🚀\r\naguarde.'

  test('keeps accented, astral, tab and line break text on both wires', () => {
    const api = { ...apiRefusal, detail: kept, message: kept }
    expect(
      decodeApiEnvelopeResultFrame(encodeApiEnvelopeResultFrame(api)),
    ).toEqual(api)
    const pause = { ...pauseRefusal, message: kept }
    expect(decodePauseChannelFrame(encodePauseChannelFrame(pause))).toEqual(
      pause,
    )
  })

  test('refuses NUL, other C0 controls and DEL', () => {
    const controls = [...Array(32).keys(), 0x7f]
      .map((code) => String.fromCharCode(code))
      .filter((char) => !['\t', '\n', '\r'].includes(char))
    expect(controls).toHaveLength(30)
    for (const char of controls) {
      const message = `a${char}b`
      expect(ApiRefusalMessage.safeParse(message).success).toBe(false)
      expect(PauseRefusalMessage.safeParse(message).success).toBe(false)
      expect(() =>
        encodeApiEnvelopeResultFrame({ ...apiRefusal, detail: message }),
      ).toThrow()
      // A peer that skips the encoder cannot smuggle the escaped form in.
      const wire = encodePauseChannelFrame({ ...pauseRefusal, message: 'ab' })
      expect(() =>
        decodePauseChannelFrame(wire.replace('"ab"', JSON.stringify(message))),
      ).toThrow()
    }
  })

  test.each(loneSurrogates)(
    'leaves out %s and still reports the refusal',
    (_, message) => {
      // The Connector attaches the text only when these schemas accept it, so
      // accepting what the encoder rejects would lose the whole refusal.
      const api = encodeApiEnvelopeResultFrame({
        ...apiRefusal,
        ...(ApiRefusalMessage.safeParse(message).success ? { message } : {}),
      })
      expect(decodeApiEnvelopeResultFrame(api)).toEqual(apiRefusal)
      const pause = encodePauseChannelFrame({
        ...pauseRefusal,
        ...(PauseRefusalMessage.safeParse(message).success ? { message } : {}),
      })
      expect(decodePauseChannelFrame(pause)).toEqual(pauseRefusal)
    },
  )
})
