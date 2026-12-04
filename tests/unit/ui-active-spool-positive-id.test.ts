import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  cloneActiveSpoolAssignments,
  parseActiveSpoolIdEntry,
  planActiveSpoolSave,
  type ActiveSpoolSavePlan,
} from '../../apps/farm/app/utils/active-spool-input.ts'
import { ActiveSpool } from '../../packages/farm-protocol/src/status.ts'

/** The assignments a changed plan carries, or a failure that names the kind. */
function planAssignments(plan: ActiveSpoolSavePlan): Record<string, number> {
  if (plan.kind === 'assigned' || plan.kind === 'cleared')
    return plan.assignments
  throw new Error(`expected a changed plan, got ${plan.kind}`)
}

describe('manual spool id entry', () => {
  it('refuses zero, which the protocol and the persisted reader reject', () => {
    for (const raw of ['0', '00', ' 0 ', '000', '000000000000000']) {
      expect(parseActiveSpoolIdEntry(raw)).toEqual({ kind: 'invalid' })
    }
  })

  it('refuses malformed ids', () => {
    for (const raw of [
      '1.5',
      '-1',
      '+1',
      '1e3',
      '0x10',
      '12a',
      'a12',
      '1 2',
      '1_000',
      '12,5',
      // Arabic-Indic digits are not the decimal digits the grammar takes.
      '١٢',
      // One digit past the bounded grammar.
      '1234567890123456',
    ]) {
      expect(parseActiveSpoolIdEntry(raw)).toEqual({ kind: 'invalid' })
    }
  })

  it('refuses nonfinite, unsafe and fractional ids', () => {
    for (const raw of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.MAX_VALUE,
      // Safe, but one digit past the bounded grammar.
      Number.MAX_SAFE_INTEGER,
      // Not representable as a safe integer.
      9007199254740993,
      1e21,
      12.5,
      -1,
      0,
    ]) {
      expect(parseActiveSpoolIdEntry(raw)).toEqual({ kind: 'invalid' })
    }
  })

  it('keeps valid decimal ids, their leading zeros and the digit bound', () => {
    expect(parseActiveSpoolIdEntry('1')).toEqual({ kind: 'id', id: 1 })
    expect(parseActiveSpoolIdEntry('007')).toEqual({ kind: 'id', id: 7 })
    expect(parseActiveSpoolIdEntry('  42  ')).toEqual({ kind: 'id', id: 42 })
    expect(parseActiveSpoolIdEntry('999999999999999')).toEqual({
      kind: 'id',
      id: 999999999999999,
    })
    expect(parseActiveSpoolIdEntry(12)).toEqual({ kind: 'id', id: 12 })
  })

  it('reads a blank entry as a clearing', () => {
    for (const raw of ['', '   ', null, undefined]) {
      expect(parseActiveSpoolIdEntry(raw)).toEqual({ kind: 'blank' })
    }
  })

  it('accepts only ids the protocol allows', () => {
    for (const raw of ['1', '7', '42', '999999999999999']) {
      const entry = parseActiveSpoolIdEntry(raw)
      const id = entry.kind === 'id' ? entry.id : 0
      expect(() =>
        ActiveSpool.parse({ slot: 'ams:0', spoolId: id }),
      ).not.toThrow()
    }
    expect(() => ActiveSpool.parse({ slot: 'ams:0', spoolId: 0 })).toThrow()
  })
})

describe('saving a manual spool assignment', () => {
  it('assigns a valid id and keeps the other slots', () => {
    const current = { 'ams:0': 1 }
    const plan = planActiveSpoolSave({
      assignments: current,
      slot: 'ams:1',
      raw: '9',
      disabled: false,
    })
    expect(plan.kind).toBe('assigned')
    expect(plan.kind === 'assigned' && plan.id).toBe(9)
    expect(planAssignments(plan)).toEqual({ 'ams:0': 1, 'ams:1': 9 })
    expect(current).toEqual({ 'ams:0': 1 })
  })

  it('clears the slot on a blank entry', () => {
    const plan = planActiveSpoolSave({
      assignments: { 'ams:0': 1, 'ams:1': 2 },
      slot: 'ams:0',
      raw: '  ',
      disabled: false,
    })
    expect(plan.kind).toBe('cleared')
    expect(planAssignments(plan)).toEqual({ 'ams:1': 2 })
    expect('ams:0' in planAssignments(plan)).toBe(false)
  })

  it('changes nothing when the id is refused', () => {
    const current = { 'ams:0': 1 }
    for (const raw of ['0', 'abc', 12.5]) {
      const plan = planActiveSpoolSave({
        assignments: current,
        slot: 'ams:0',
        raw,
        disabled: false,
      })
      expect(plan).toEqual({ kind: 'refused' })
      expect(current).toEqual({ 'ams:0': 1 })
    }
  })

  it('changes nothing while manual assignment is disabled', () => {
    const current = { 'ams:0': 1 }
    for (const raw of ['9', '']) {
      const plan = planActiveSpoolSave({
        assignments: current,
        slot: 'ams:0',
        raw,
        disabled: true,
      })
      expect(plan).toEqual({ kind: 'blocked' })
      expect(current).toEqual({ 'ams:0': 1 })
    }
  })

  it('never shares the caller record with the plan or the emitted copy', () => {
    const current = { 'ams:0': 1 }
    const plan = planActiveSpoolSave({
      assignments: current,
      slot: 'ams:1',
      raw: '9',
      disabled: false,
    })
    const next = planAssignments(plan)
    expect(next).not.toBe(current)
    expect(next).toEqual({ 'ams:0': 1, 'ams:1': 9 })
    const payload = cloneActiveSpoolAssignments(next)
    expect(payload).not.toBe(next)
    expect(payload).toEqual(next)
    payload['ams:0'] = 99
    expect(next).toEqual({ 'ams:0': 1, 'ams:1': 9 })
  })
})

describe('the manual assignment save caller', () => {
  const component = readFileSync(
    resolve(
      import.meta.dirname,
      '../../apps/farm/app/components/farm/ActiveSpoolAssign.vue',
    ),
    'utf8',
  )

  it('routes the save through the shared helper', () => {
    expect(component).toContain("from '../../utils/active-spool-input.ts'")
    expect(component).toContain('planActiveSpoolSave({')
    expect(component).toContain('disabled: disabled.value')
    expect(component).toContain("emit('change', cloneActiveSpoolAssignments(")
  })

  it('keeps the bounded decimal grammar out of the component', () => {
    expect(component).not.toContain('d{1,15}')
    // No inline parse of the operator entry may come back: the grammar that
    // accepted a zero id lives in the helper, with the positive id rule.
    expect(component).not.toMatch(/=\s*Number\(/)
  })
})
