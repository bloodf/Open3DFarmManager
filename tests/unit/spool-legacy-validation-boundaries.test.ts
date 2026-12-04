import { describe, expect, it } from 'vitest'
import {
  asBool,
  asDateTime,
  asFloat,
  asInt,
  byFieldOrder,
  checkBody,
  type FieldSpec,
} from '../../apps/farm/server/utils/spool-library/legacy-api/validation.ts'
import { spoolmanDateTime } from '../../apps/farm/server/utils/spool-library/legacy-api/compat.ts'

const loc = ['body', 'value']
const value = (checked: ReturnType<typeof asInt>) =>
  checked.ok ? checked.value : checked.issue.type

const tooLate = (input: unknown) => ({
  ok: false,
  issue: {
    type: 'datetime_parsing',
    loc,
    msg: 'Input should be a valid datetime, dates after 9999 are not supported as unix timestamps',
    input,
    ctx: { error: 'dates after 9999 are not supported as unix timestamps' },
  },
})

const invalid = (input: unknown) => ({
  ok: false,
  issue: {
    type: 'datetime_parsing',
    loc,
    msg: 'Input should be a valid datetime',
    input,
  },
})

/** Last millisecond of year 9999, UTC. */
const LAST_MS = 253_402_300_799_999
/** Largest instant a JS `Date` can hold. */
const DATE_MAX_MS = 8_640_000_000_000_000
const NON_FINITE = [
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  Number.NaN,
  '9'.repeat(400),
]

describe('Spoolman legacy numeric coercion', () => {
  it.each([
    ['1', 1],
    ['1.', 1],
    ['1.5', 1.5],
    ['.5', 0.5],
    [' +12.50e1 ', 125],
    ['-3E-2', -0.03],
    [true, 1],
    [false, 0],
  ])('accepts %j as a float', (input, expected) => {
    expect(asFloat(loc, input)).toEqual({ ok: true, value: expected })
  })

  it.each([
    ['', 'float_parsing'],
    ['.', 'float_parsing'],
    ['1..2', 'float_parsing'],
    ['1.2.3', 'float_parsing'],
    ['0x10', 'float_parsing'],
    ['1e', 'float_parsing'],
    ['nan', 'finite_number'],
    ['-Infinity', 'finite_number'],
    ['1e999', 'finite_number'],
    [null, 'float_type'],
    [[], 'float_type'],
  ])('rejects %j as a float with %s', (input, type) => {
    expect(asFloat(loc, input)).toMatchObject({
      ok: false,
      issue: { type, loc, input },
    })
  })

  it('rejects a long digit run with a bad tail without backtracking', () => {
    const input = `${'1'.repeat(40_000)}x`
    const start = performance.now()
    expect(asFloat(loc, input)).toMatchObject({
      ok: false,
      issue: { type: 'float_parsing' },
    })
    expect(performance.now() - start).toBeLessThan(1000)
  })

  it('keeps integers within the safe range', () => {
    expect(value(asInt(loc, '9007199254740991'))).toBe(Number.MAX_SAFE_INTEGER)
    expect(value(asInt(loc, -Number.MAX_SAFE_INTEGER))).toBe(
      -Number.MAX_SAFE_INTEGER,
    )
    expect(value(asInt(loc, ' 42.000 '))).toBe(42)
    expect(value(asInt(loc, '9007199254740992'))).toBe('int_parsing_size')
    expect(value(asInt(loc, 2 ** 53))).toBe('int_parsing_size')
    expect(value(asInt(loc, '1e3'))).toBe('int_parsing')
    expect(value(asInt(loc, '1.5'))).toBe('int_parsing')
    expect(value(asInt(loc, 1.5))).toBe('int_from_float')
    expect(value(asInt(loc, Number.POSITIVE_INFINITY))).toBe('finite_number')
  })

  it('reads booleans from the accepted words only', () => {
    for (const input of [true, 1, '1', 'TRUE', 't', 'Yes', 'y', 'on'])
      expect(asBool(loc, input)).toEqual({ ok: true, value: true })
    for (const input of [false, 0, '0', 'False', 'f', 'NO', 'n', 'off'])
      expect(asBool(loc, input)).toEqual({ ok: true, value: false })
    for (const input of [2, -1, 0.5, '', ' true', '2'])
      expect(asBool(loc, input)).toMatchObject({
        ok: false,
        issue: { type: 'bool_parsing', input },
      })
    expect(asBool(loc, {})).toMatchObject({
      ok: false,
      issue: { type: 'bool_type' },
    })
  })
})

describe('Spoolman legacy datetime coercion', () => {
  it('accepts timestamps up to the end of year 9999', () => {
    expect(asDateTime(loc, 0)).toEqual({ ok: true, value: 0 })
    expect(asDateTime(loc, '1714521600')).toEqual({
      ok: true,
      value: 1_714_521_600_000,
    })
    expect(asDateTime(loc, 1_714_521_600_000)).toEqual({
      ok: true,
      value: 1_714_521_600_000,
    })
    expect(asDateTime(loc, LAST_MS)).toEqual({ ok: true, value: LAST_MS })
    expect(asDateTime(loc, '9999-12-31T23:59:59.999Z')).toEqual({
      ok: true,
      value: LAST_MS,
    })
  })

  it.each(NON_FINITE)(
    'rejects the non-finite timestamp %s with the after-9999 message',
    (input) => {
      expect(asDateTime(loc, input)).toEqual(tooLate(input))
    },
  )

  it.each([
    [LAST_MS + 1, LAST_MS + 1],
    ['253402300800000', 253_402_300_800_000],
    [DATE_MAX_MS, DATE_MAX_MS],
    [String(DATE_MAX_MS), DATE_MAX_MS],
  ])('accepts %j, which a Date can still format', (input, expected) => {
    const checked = asDateTime(loc, input)
    expect(checked).toEqual({ ok: true, value: expected })
    if (checked.ok) expect(() => spoolmanDateTime(checked.value)).not.toThrow()
  })

  it.each([
    DATE_MAX_MS + 1000,
    9e15,
    Number.MAX_SAFE_INTEGER,
    2 ** 53,
    1e300,
    '9000000000000000',
  ])('rejects %j, which a Date cannot format', (input) => {
    expect(asDateTime(loc, input)).toEqual(invalid(input))
    // The bound exists because serializing such a value throws.
    expect(() => spoolmanDateTime(Number(input))).toThrow(RangeError)
  })

  it('echoes a rejected numeric string as the client sent it', () => {
    expect(asDateTime(loc, '-5')).toEqual({
      ok: false,
      issue: {
        type: 'datetime_parsing',
        loc,
        msg: 'Input should be a valid datetime',
        input: '-5',
      },
    })
    const huge = '9'.repeat(400)
    expect(asDateTime(loc, huge)).toEqual(tooLate(huge))
  })
})

describe('Spoolman legacy body validation', () => {
  const fields: [string, FieldSpec][] = [
    ['first', { kind: 'int', required: true }],
    ['extra', { kind: 'extra' }],
    ['last', { kind: 'bool', nullable: false }],
  ]
  const json = (text: string) => ({
    kind: 'json' as const,
    value: JSON.parse(text) as unknown,
  })

  it('reports issues in declaration order, not in client order', () => {
    const checked = checkBody(
      json('{"last":null,"extra":{"b":1,"a":2},"first":"x"}'),
      fields,
    )
    expect(checked.issues.map((issue) => [issue.type, issue.loc])).toEqual([
      ['int_parsing', ['body', 'first']],
      ['string_type', ['body', 'extra', 'b']],
      ['string_type', ['body', 'extra', 'a']],
      ['bool_type', ['body', 'last']],
    ])
    expect([...checked.set]).toEqual(['first', 'extra', 'last'])
    const rule = {
      type: 'value_error',
      loc: ['body', 'first'],
      msg: 'Value error, x',
      input: null,
    }
    expect(byFieldOrder([...checked.issues.slice(1), rule], fields)[0]).toBe(
      rule,
    )
  })

  it('keeps every extra key the client sent, including __proto__', () => {
    for (const sent of ['"x"', 'null']) {
      const checked = checkBody(
        json(`{"first":1,"extra":{"__proto__":${sent},"ok":"y"}}`),
        fields,
      )
      expect(checked.ok).toBe(true)
      const extra = checked.values.extra as Record<string, unknown>
      expect(Object.entries(extra)).toEqual([
        ['__proto__', JSON.parse(sent)],
        ['ok', 'y'],
      ])
      expect(Object.getPrototypeOf(extra)).toBe(Object.prototype)
    }
  })
})
