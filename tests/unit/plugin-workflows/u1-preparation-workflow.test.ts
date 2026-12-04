// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { describe, it, expect } from 'vitest'
import {
  type PreparationPolicy,
  createU1PreparationWorkflow,
} from '../../../apps/farm/app/utils/u1-file-preparation-workflow.ts'
const selection = { policies: ['chamberWait'], purifier: 'unchanged' } as const
const file = (text: string, name = 'local.gcode') => ({
  name,
  bytes: new TextEncoder().encode(text),
})
describe('local U1 preparation review and confirmation', () => {
  it('previews exact source policy output and downloads only an explicitly confirmed separate copy', () => {
    const workflow = createU1PreparationWorkflow()
    const input = file('M190 S60\r\nG1 X7 ; preserve\r\n')
    const original = input.bytes.slice()
    const result = workflow.preview(input, selection)
    expect(result.kind).toBe('review')
    if (result.kind !== 'review') throw new Error('Expected review')
    expect(result.after).toBe(
      '; u1control: version OpenFarm-local-9a3e3e0\r\nM190 S60\r\n; u1control: chamber wait\r\nWAIT_CHAMBER_TEMP TIMEOUT=180\r\nG1 X7 ; preserve\r\n',
    )
    expect(workflow.confirm(result.revision, false)).toBeNull()
    const prepared = workflow.confirm(result.revision, true)
    expect(prepared?.name).toBe('local.preparado.gcode')
    expect(new TextDecoder().decode(prepared?.bytes)).toBe(result.after)
    expect(input.bytes).toEqual(original)
    expect(workflow.confirm(result.revision, true)).toBeNull()
  })
  it('ignores an older file read that completes after a new identity', async () => {
    const workflow = createU1PreparationWorkflow()
    let finish: (bytes: ArrayBuffer) => void = () => {
      throw new Error('Read not started')
    }
    const oldRead = workflow.readFile({
      name: 'old.gcode',
      size: 1,
      arrayBuffer: () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    })
    const current = await workflow.readFile({
      name: 'current.gcode',
      size: 1,
      arrayBuffer: async () => new ArrayBuffer(1),
    })
    finish(new ArrayBuffer(1))
    expect(await oldRead).toEqual({ kind: 'stale' })
    expect(current.kind === 'loaded' && current.input.name).toBe(
      'current.gcode',
    )
  })
  it.each<{ policy: PreparationPolicy; before: string; expected: string }>([
    {
      policy: 'wholeBedMesh',
      before: 'BED_MESH_CALIBRATE MESH_MIN=0,0 Z_OFFSET=1',
      expected: 'BED_MESH_CALIBRATE PROBE_COUNT=11,11 Z_OFFSET=1',
    },
    {
      policy: 'byObjectLiftFix',
      before:
        '; print_sequence = by object\n; max_print_height = 20\n; Change Tool0 -> Tool1\nG91\nG1 Z1 F600\nG90',
      expected: 'G90\nG1 Z20 F600',
    },
    {
      policy: 'realTotalLayers',
      before:
        'SET_PRINT_STATS_INFO TOTAL_LAYER=90\n; CHANGE_LAYER\n; LAYER_CHANGE',
      expected: 'SET_PRINT_STATS_INFO TOTAL_LAYER=2',
    },
    {
      policy: 'fanOffProbing',
      before: 'PRINT_START\nG28 Z',
      expected: 'M107 ; u1control: fan off while probing\nG28 Z',
    },
  ])(
    'applies only the explicitly requested $policy port',
    ({ policy, before, expected }) => {
      const workflow = createU1PreparationWorkflow()
      const review = workflow.preview(file(before), {
        policies: [policy],
        purifier: 'unchanged',
      })
      expect(review.kind === 'review' && review.after).toContain(expected)
    },
  )
  it('uses an explicit purifier mode and preserves existing purifier commands when unchanged', () => {
    const workflow = createU1PreparationWorkflow()
    const before = 'PRINT_START\nSET_PURIFIER_MODE MODE=7\nM190 S60'
    const unchanged = workflow.preview(file(before), selection)
    expect(unchanged.kind === 'review' && unchanged.after).toContain(
      'SET_PURIFIER_MODE MODE=7',
    )
    const strong = workflow.preview(file(before), {
      policies: [],
      purifier: 'strong',
    })
    expect(strong.kind === 'review' && strong.after).toContain(
      'SET_PURIFIER_MODE MODE=1 DESIRE_TEMP=42 ALARM_TEMP=48 FAN_SPEED=0.6 DELAY_OFF=0',
    )
    if (unchanged.kind !== 'review') throw new Error('Expected review')
    expect(workflow.confirm(unchanged.revision, true)).toBeNull()
    expect(
      workflow.preview(
        file('; u1control: purifier strong\nSET_PURIFIER_MODE MODE=1'),
        selection,
      ).kind,
    ).toBe('refused')
  })
  it('refuses missing inputs and missing explicit policy', () => {
    const workflow = createU1PreparationWorkflow()
    expect(workflow.preview(null, selection).kind).toBe('refused')
    expect(
      workflow.preview(file('G1 X1'), { policies: [], purifier: 'unchanged' })
        .kind,
    ).toBe('refused')
  })
  it.each([
    file('PK binary', 'part.3mf'),
    file('G1\u0000X1'),
    file('G1\r\nG2\n'),
    { name: 'bad.gcode', bytes: new Uint8Array([255]) },
    file(''),
    file('x'.repeat(4097)),
  ])(
    'refuses unsupported or malformed content without releasing a result',
    (input) => {
      const workflow = createU1PreparationWorkflow()
      expect(workflow.preview(input, selection).kind).toBe('refused')
      expect(workflow.confirm(1, true)).toBeNull()
    },
  )
  it('invalidates stale revisions on file identity switches, refusals and explicit choice changes', () => {
    const workflow = createU1PreparationWorkflow()
    const first = workflow.preview(file('M190 S60', 'first.gcode'), selection)
    if (first.kind !== 'review') throw new Error('Expected review')
    const second = workflow.preview(file('M190 S70', 'second.gcode'), selection)
    expect(workflow.confirm(first.revision, true)).toBeNull()
    if (second.kind !== 'review') throw new Error('Expected review')
    workflow.invalidate()
    expect(workflow.confirm(second.revision, true)).toBeNull()
    const third = workflow.preview(file('M190 S80'), selection)
    workflow.preview(null, selection)
    if (third.kind !== 'review') throw new Error('Expected review')
    expect(workflow.confirm(third.revision, true)).toBeNull()
  })
  it('preserves BOM, no final newline and unrelated commands with only selected policies', () => {
    const result = createU1PreparationWorkflow().preview(
      file(
        '\uFEFFPRINT_START\nBED_MESH_CALIBRATE MESH_MIN=0,0\nG28 Z\nM190 S50',
      ),
      selection,
    )
    if (result.kind !== 'review') throw new Error('Expected review')
    expect(result.after).toBe(
      '\uFEFF; u1control: version OpenFarm-local-9a3e3e0\nPRINT_START\nBED_MESH_CALIBRATE MESH_MIN=0,0\nG28 Z\nM190 S50\n; u1control: chamber wait\nWAIT_CHAMBER_TEMP TIMEOUT=180',
    )
  })
})
