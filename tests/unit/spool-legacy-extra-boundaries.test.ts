import { describe, expect, it } from 'vitest'
import {
  compileExtraFilters,
  extraDictError,
  extraSortValue,
  extraValueError,
  mergeExtra,
} from '../../apps/farm/server/utils/spool-library/legacy-api/extra-fields.ts'
import type {
  SpoolExtraFieldDefinition,
  SpoolExtraFieldType,
} from '../../apps/farm/server/utils/spool-library/scope.ts'

const field = (
  fieldType: SpoolExtraFieldType,
  overrides: Partial<SpoolExtraFieldDefinition> = {},
): SpoolExtraFieldDefinition => ({
  entityType: 'spool',
  key: 'f',
  name: 'F',
  fieldType,
  order: 0,
  unit: null,
  defaultValue: null,
  choices: null,
  multiChoice: false,
  ...overrides,
})

/** Which of the stored values (undefined = no row) a filter term keeps. */
const kept = (
  definition: SpoolExtraFieldDefinition,
  term: string,
  stored: (string | undefined)[],
) => {
  const [match] = compileExtraFilters([definition], new Map([['f', term]]))
  return stored.filter((value) =>
    match!(value === undefined ? {} : { f: value }),
  )
}

describe('extra-field value validation', () => {
  it.each(['1.0', '-0.0', '1e3', '1E+3'])(
    'refuses the JSON float %s for an integer field, as upstream does',
    (value) => {
      expect(extraValueError(field('integer'), value)).toBe(
        'Value is not an integer.',
      )
      expect(extraValueError(field('float'), value)).toBeNull()
    },
  )

  it.each(['[1.0, 2]', '[null, 2e1]'])(
    'refuses the JSON float inside the integer range %s',
    (value) => {
      expect(extraValueError(field('integer_range'), value)).toBe(
        'Value list must contain only integers or null.',
      )
      expect(extraValueError(field('float_range'), value)).toBeNull()
    },
  )

  it('keeps zero, false, negative numbers and open range ends valid', () => {
    expect(extraValueError(field('integer'), '0')).toBeNull()
    expect(extraValueError(field('integer'), ' -12 ')).toBeNull()
    expect(extraValueError(field('float'), '0')).toBeNull()
    expect(extraValueError(field('boolean'), 'false')).toBeNull()
    expect(extraValueError(field('text'), '""')).toBeNull()
    expect(extraValueError(field('integer_range'), '[0, null]')).toBeNull()
    expect(extraValueError(field('integer_range'), '[null, null]')).toBeNull()
    expect(extraValueError(field('float_range'), '[null, 0.0]')).toBeNull()
  })

  it('does not take booleans as numbers or numbers as booleans', () => {
    expect(extraValueError(field('integer'), 'false')).toBe(
      'Value is not an integer.',
    )
    expect(extraValueError(field('float'), 'true')).toBe(
      'Value is not a float.',
    )
    expect(extraValueError(field('boolean'), '0')).toBe(
      'Value is not a boolean.',
    )
  })

  it('accepts only the non-finite literals that Python accepts', () => {
    for (const value of ['NaN', 'Infinity', '-Infinity'])
      expect(extraValueError(field('float'), value)).toBeNull()
    for (const value of ['-NaN', ' NaN', '+Infinity'])
      expect(extraValueError(field('float'), value)).toBe(
        'Value is not valid JSON.',
      )
    expect(extraValueError(field('integer'), 'NaN')).toBe(
      'Value is not an integer.',
    )
  })

  it('checks size, JSON syntax, choices and unknown keys', () => {
    expect(extraValueError(field('text'), `"${'a'.repeat(65534)}"`)).toBe(
      'Value is too big, max size is 65535 characters.',
    )
    expect(extraValueError(field('text'), '{')).toBe('Value is not valid JSON.')
    const choice = field('choice', { choices: ['a'], multiChoice: true })
    expect(extraValueError(choice, '[]')).toBeNull()
    expect(extraValueError(choice, '["b"]')).toBe(
      'Value list contains invalid choices.',
    )
    expect(extraDictError([field('integer')], { f: null })).toBeNull()
    expect(extraDictError([field('integer')], { constructor: '1' })).toBe(
      'Unknown extra field constructor.',
    )
    expect(extraDictError([field('integer')], { f: '1.5' })).toBe(
      'Invalid extra field for key f: Value is not an integer.',
    )
  })
})

describe('extra-field merge', () => {
  it('keeps stored values whose keys are also Object.prototype members', () => {
    const current = JSON.parse(
      '{"constructor":"1","__proto__":"2","valueof":"3"}',
    ) as Record<string, unknown>
    const merged = mergeExtra(current, { other: '0' })
    expect(Object.entries(merged)).toEqual([
      ['constructor', '1'],
      ['__proto__', '2'],
      ['valueof', '3'],
      ['other', '0'],
    ])
    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype)
  })

  it('clears only on an explicit null and keeps zero and false', () => {
    expect(
      mergeExtra(
        { zero: '0', off: 'false', gone: '"x"', constructor: '1' },
        { gone: null, constructor: null, empty: '""' },
      ),
    ).toEqual({ zero: '0', off: 'false', empty: '""' })
  })
})

describe('extra-field filtering', () => {
  it('finds stored zero and false and separates them from unset', () => {
    const stored = ['0', '1', 'null', undefined]
    expect(kept(field('integer'), '0', stored)).toEqual(['0'])
    expect(kept(field('integer'), ':0', stored)).toEqual(['0', 'null'])
    expect(kept(field('integer'), '', stored)).toEqual(['null', undefined])
    expect(
      kept(field('boolean'), 'false', ['false', 'true', undefined]),
    ).toEqual(['false'])
    expect(kept(field('boolean'), '', ['false', 'true', undefined])).toEqual([
      'false',
      undefined,
    ])
    expect(
      kept(field('integer_range'), '0:0', ['[0, 0]', '[null, 0]', '[0, null]']),
    ).toEqual(['[0, 0]'])
  })

  it('treats a non-array value left in a range field as having no ends', () => {
    // A field deleted keeping its values and recreated with another type.
    const stored = ['"57"', '{"0": 5, "1": 7}', '5', '[5, 7]']
    expect(kept(field('integer_range'), '1:9', stored)).toEqual(['[5, 7]'])
    expect(kept(field('float_range'), ':9', stored)).toEqual(['[5, 7]'])
  })

  it.each([
    ['integer', '1.5', "Invalid integer filter value for 'f': 1.5"],
    ['integer', ':', "Invalid integer range filter value for 'f': :"],
    ['float', 'x:', "Invalid float range filter value for 'f': x:"],
    ['boolean', '0', "Invalid boolean filter value: '0'"],
    [
      'integer_range',
      '5',
      "Invalid range filter value for 'f': 5. Expected '<min>:<max>'.",
    ],
    [
      'datetime',
      '|',
      "Invalid datetime range filter for 'f': '|'. Expected '<start>|<end>' with at least one end given.",
    ],
  ] as const)(
    'refuses a mistyped %s filter %s before matching anything',
    (type, term, message) => {
      expect(() =>
        compileExtraFilters([field(type)], new Map([['f', term]])),
      ).toThrow(new Error(message))
    },
  )

  it('ignores filters on unregistered keys', () => {
    expect(compileExtraFilters([], new Map([['f', 'x']]))).toEqual([])
  })
})

describe('extra-field sort values', () => {
  it('keeps zero sortable and yields null when there is no value', () => {
    expect(extraSortValue(field('integer'), '0')).toBe(0)
    expect(extraSortValue(field('float'), '0.0')).toBe(0)
    expect(extraSortValue(field('boolean'), 'false')).toBe('false')
    expect(extraSortValue(field('integer_range'), '[0, 3]')).toBe(0)
    expect(extraSortValue(field('integer_range'), '[null, 3]')).toBeNull()
    for (const missing of [undefined, null, 0, false])
      expect(extraSortValue(field('integer'), missing)).toBeNull()
  })

  it.each(['integer_range', 'float_range'] as const)(
    'gives no %s sort value to a non-array stored value',
    (type) => {
      for (const stored of ['"57"', '{"0": 5}', '5', 'not json'])
        expect(extraSortValue(field(type), stored)).toBeNull()
    },
  )
})
