import { describe, expect, it } from 'vitest'
import { allowDismiss } from '../../../apps/farm/app/utils/orca-spool-delete-confirm/interaction'

describe('destructive confirmation dismissal', () => {
  it('allows cancel and Escape when no operation is pending', () => {
    expect(allowDismiss(false)).toBe(true)
    expect(allowDismiss(undefined)).toBe(true)
  })

  it('blocks dismissal while an operation is pending', () => {
    expect(allowDismiss(true)).toBe(false)
  })
})
