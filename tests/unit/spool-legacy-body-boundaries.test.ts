import { describe, expect, it } from 'vitest'
import {
  classifyLegacyBody,
  describeLegacyBody,
} from '../../apps/farm/server/utils/spool-library/legacy-api/body.ts'

const JSON_TYPE = 'application/json'

describe('absent legacy bodies', () => {
  it.each([undefined, ''])('treats %j as no body', (raw) => {
    expect(classifyLegacyBody(raw, JSON_TYPE)).toEqual({ kind: 'none' })
    expect(classifyLegacyBody(raw, undefined)).toEqual({ kind: 'none' })
    expect(describeLegacyBody(raw, JSON_TYPE)).toEqual({
      contentType: JSON_TYPE,
    })
    expect(describeLegacyBody(raw, undefined)).toEqual({})
  })

  it('keeps JSON null apart from an empty body in the details only', () => {
    expect(classifyLegacyBody(' null\n', JSON_TYPE)).toEqual({ kind: 'none' })
    expect(describeLegacyBody(' null\n', JSON_TYPE)).toEqual({
      contentType: JSON_TYPE,
      jsonNull: true,
    })
  })

  it.each(['0', 'false', '""'])('keeps the falsy JSON value %s', (raw) => {
    expect(classifyLegacyBody(raw, JSON_TYPE)).toEqual({
      kind: 'json',
      value: JSON.parse(raw),
    })
  })
})

describe('media type selection', () => {
  it.each([
    undefined,
    '',
    'application/json',
    ' Application/JSON ; charset=utf-8',
    'application/merge-patch+json',
  ])('parses JSON for content type %j', (contentType) => {
    expect(classifyLegacyBody('{"a":1}', contentType)).toEqual({
      kind: 'json',
      value: { a: 1 },
    })
  })

  it.each([
    'text/plain',
    'text/json',
    'text/problem+json',
    'application/jsonp',
    'application/x-www-form-urlencoded',
  ])('passes %s through as raw text without a decode error', (contentType) => {
    expect(classifyLegacyBody('{broken', contentType)).toEqual({
      kind: 'raw',
      text: '{broken',
    })
    expect(describeLegacyBody('{broken', contentType)).toEqual({ contentType })
  })
})

describe('malformed legacy bodies', () => {
  it.each([
    [' \n', 'Expecting value'],
    ['{broken', 'Expecting property name enclosed in double quotes'],
    ['{"a" 1}', "Expecting ':' delimiter"],
    ['[1 2]', "Expecting ',' delimiter"],
    ['"EUR', 'Unterminated string starting at'],
    ['{} {}', 'Extra data'],
  ])("reports Python's decode error for %j", (raw, error) => {
    expect(classifyLegacyBody(raw, JSON_TYPE)).toEqual({ kind: 'invalid-json' })
    expect(describeLegacyBody(raw, JSON_TYPE)).toEqual({
      contentType: JSON_TYPE,
      error,
    })
  })

  it.each([
    ['unclosed arrays', '['.repeat(100_000)],
    ['unclosed objects', '{"a":'.repeat(100_000)],
    [
      'trailing data after deep nesting',
      `${'['.repeat(100_000)}${']'.repeat(100_000)}x`,
    ],
  ])('classifies %s as invalid JSON without throwing', (_name, raw) => {
    expect(classifyLegacyBody(raw, JSON_TYPE)).toEqual({ kind: 'invalid-json' })
    // No decode error: consumers fall back to their default `json_invalid`.
    expect(describeLegacyBody(raw, JSON_TYPE)).toEqual({
      contentType: JSON_TYPE,
    })
  })

  it.each([
    '{"password":"hunter2-secret"',
    '{"password":"hunter2-secret\\q"}',
    'hunter2-secret',
    '{"a":1} hunter2-secret',
    `${'['.repeat(100_000)}"hunter2-secret"`,
  ])('never reflects the body or header parameters (case %#)', (raw) => {
    const contentType = 'application/json; token=hunter2-secret'
    const result = JSON.stringify([
      classifyLegacyBody(raw, contentType),
      describeLegacyBody(raw, contentType),
    ])
    expect(result).not.toContain('hunter2')
  })
})
