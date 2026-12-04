import { describe, expect, it } from 'vitest'
import { halotJobIdentity } from '../../packages/connector/src/halot/control-driver.ts'
import { HALOT_QUALIFIED_WRITES } from '../../packages/connector/src/halot/qualification.ts'

describe('HALOT identity prerequisites', () => {
  it.each([
    '',
    ' ',
    'job',
    'unknown',
    'unknown.ctb',
    'default.cxdlpv4',
    'filename',
    ' part.ctb',
  ])('rejects ambiguous job identity %j', (name) => {
    expect(halotJobIdentity(name)).toBe(false)
  })
  it('accepts a specific job name without inventing a protocol extension requirement', () => {
    expect(halotJobIdentity('bracket-revision-3')).toBe(true)
    expect(halotJobIdentity('bracket.cxdlpv4')).toBe(true)
  })
  it('ships an immutable empty qualification list', () => {
    expect(HALOT_QUALIFIED_WRITES).toEqual([])
    expect(Object.isFrozen(HALOT_QUALIFIED_WRITES)).toBe(true)
  })
})
