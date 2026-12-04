// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  createEmbedderWorkflow,
  type WorkflowInput,
} from '../../../apps/farm/app/utils/insertion-planner/workflow'

const valid = (): WorkflowInput => ({
  source: 'model-v1',
  objectId: 'part-a',
  insert: 'disc',
  kind: 'magnet',
  shape: 'hexagon',
  mode: 'embedded',
  length: 10,
  width: 10,
  thickness: 2,
  xyClearance: 0.2,
  zClearance: 0.2,
  cover: 1,
  point: [5, 6, 10],
  normal: [0, 0, 1],
  spin: 0,
  grid: { first: 0.2, height: 0.2 },
  layers: { profile: false, objectIndex: 2, ranges: [] },
  instancesRigid: true,
  polarity: null,
})
describe('connected embedder workflow', () => {
  it('plans and exports the chosen source-matched pocket and pause', () => {
    const workflow = createEmbedderWorkflow()
    const result = workflow.run(valid())
    expect(result.kind).toBe('ready')
    if (result.kind !== 'ready') throw new Error('expected ready')
    expect(result.pocket).toMatchObject({
      face: 'top',
      shape: 'hexagon',
      size: [10.4, 10.4, 2.2],
      floor: 6.8,
      top: 9,
      pauseZ: 9.2,
      cover: 1,
    })
    expect(result.pocket.transform).toEqual([
      1, 0, 0, 5, 0, 1, 0, 6, 0, 0, 1, 6.8, 0, 0, 0, 1,
    ])
    expect(JSON.parse(workflow.exportPlan(valid()) ?? 'null')).toMatchObject({
      input: { source: 'model-v1', objectId: 'part-a' },
      pocket: { pauseZ: 9.2 },
    })
  })
  it.each([
    null,
    {},
    { ...valid(), source: '' },
    { ...valid(), thickness: '' },
    { ...valid(), length: 301 },
    { ...valid(), length: Number.MIN_VALUE },
    { ...valid(), grid: { first: 0.2, height: Number.MIN_VALUE } },
    { ...valid(), normal: [0, 0, 0] },
    { ...valid(), point: [Infinity, 0, 1] },
    { ...valid(), layers: { profile: false, objectIndex: 0, ranges: [NaN] } },
  ])(
    'refuses malformed or missing inputs and clears prior output: %j',
    (raw) => {
      const workflow = createEmbedderWorkflow()
      workflow.run(valid())
      expect(workflow.run(raw)).toMatchObject({
        kind: 'blocked',
        code: 'bad_request',
      })
      expect(workflow.exportPlan(valid())).toBeNull()
    },
  )
  it('invalidates on edits, malformed export and identity switches', () => {
    const workflow = createEmbedderWorkflow()
    expect(workflow.exportPlan(valid())).toBeNull()
    workflow.run(valid())
    expect(workflow.exportPlan({ ...valid(), cover: 2 })).toBeNull()
    workflow.run(valid())
    expect(workflow.exportPlan(null)).toBeNull()
    workflow.run(valid())
    workflow.clear()
    expect(workflow.result).toEqual({ kind: 'empty' })
    workflow.run(valid())
    workflow.updateIdentity('other-user/model-v2/part-b')
    expect(workflow.result).toEqual({ kind: 'empty' })
    expect(workflow.exportPlan(valid())).toBeNull()
  })
  it('refuses global and object variable layers only for embedded plans', () => {
    const workflow = createEmbedderWorkflow()
    for (const layers of [
      { profile: true, objectIndex: 2, ranges: [] },
      { profile: false, objectIndex: 2, ranges: [2] },
    ]) {
      expect(workflow.run({ ...valid(), layers })).toMatchObject({
        kind: 'blocked',
        code: 'variable_layer_height',
      })
      expect(workflow.run({ ...valid(), layers, mode: 'open' })).toMatchObject({
        kind: 'ready',
        pocket: { pauseZ: null, floor: null },
      })
    }
    expect(workflow.run({ ...valid(), grid: null })).toMatchObject({
      kind: 'blocked',
      code: 'no_layer_height',
    })
    expect(
      workflow.run({ ...valid(), mode: 'open', grid: null }),
    ).toMatchObject({ kind: 'ready', pocket: { size: [10.4, 10.4, 3.2] } })
    expect(
      workflow.run({
        ...valid(),
        layers: { profile: false, objectIndex: 2, ranges: [1] },
      }),
    ).toMatchObject({ kind: 'ready' })
  })
  it('preserves bottom, side, tilted and unsafe-instance source behavior', () => {
    const workflow = createEmbedderWorkflow()
    expect(
      workflow.run({ ...valid(), normal: [0, 0, -1], point: [0, 0, 1] }),
    ).toMatchObject({
      kind: 'ready',
      pocket: { face: 'bottom', floor: 2, top: 4.2, pauseZ: 4.4 },
    })
    expect(workflow.run({ ...valid(), normal: [1, 0, 0] })).toMatchObject({
      kind: 'ready',
      pocket: {
        face: 'side',
        shape: 'slot',
        floor: 4.8,
        top: 15,
        pauseZ: 15.2,
      },
    })
    expect(workflow.run({ ...valid(), normal: [1, 0, 1] })).toMatchObject({
      kind: 'blocked',
      code: 'tilted_face',
    })
    expect(workflow.run({ ...valid(), instancesRigid: false })).toMatchObject({
      kind: 'blocked',
      code: 'instances_differ',
    })
    expect(workflow.run({ ...valid(), point: [0, 0, 2] })).toMatchObject({
      kind: 'blocked',
      code: 'below_bed',
    })
    expect(workflow.run({ ...valid(), point: [0, 0, 3.2] })).toMatchObject({
      kind: 'blocked',
      code: 'no_floor',
    })
  })
  it('selects source presets, edits local presets, rejects invalid edits and isolates identities', () => {
    const workflow = createEmbedderWorkflow()
    expect(workflow.selectPreset('nfc-card')).toEqual({
      insert: 'block',
      kind: 'nfc',
      length: 85.6,
      width: 54,
      thickness: 0.9,
    })
    expect(workflow.selectPreset('magnet-disc-10x2')).toEqual({
      insert: 'disc',
      kind: 'magnet',
      length: 10,
      width: 10,
      thickness: 2,
    })
    expect(workflow.selectPreset('nut-hex-m3')).toEqual({
      insert: 'disc',
      kind: 'nut',
      length: 5.5,
      width: 5.5,
      thickness: 2.4,
    })
    expect(
      workflow.run({ ...valid(), kind: 'nfc', polarity: 'N' }),
    ).toMatchObject({ kind: 'blocked', code: 'bad_request' })
    workflow.run(valid())
    workflow.savePreset({
      id: 'user-a',
      name: 'Meu ímã',
      kind: 'magnet',
      shape: 'disc',
      d: 6,
      t: 2,
    })
    expect(workflow.result).toEqual({ kind: 'empty' })
    expect(workflow.selectPreset('user-a')).toEqual({
      insert: 'disc',
      kind: 'magnet',
      length: 6,
      width: 6,
      thickness: 2,
    })
    workflow.savePreset({
      id: 'user-a',
      name: 'Outro',
      kind: 'nfc',
      shape: 'block',
      l: 20,
      w: 10,
      t: 1,
    })
    expect(workflow.presets).toHaveLength(1)
    expect(workflow.selectPreset('user-a')).toEqual({
      insert: 'block',
      kind: 'nfc',
      length: 20,
      width: 10,
      thickness: 1,
    })
    expect(() =>
      workflow.savePreset({
        name: '',
        kind: 'magnet',
        shape: 'disc',
        d: 0,
        t: 2,
      }),
    ).toThrow()
    expect(() => workflow.selectPreset('missing')).toThrow()
    workflow.removePreset('user-a')
    expect(workflow.presets).toEqual([])
    expect(() => workflow.removePreset('missing')).toThrow()
    workflow.savePreset({
      id: 'user-b',
      name: 'Local',
      kind: 'magnet',
      shape: 'disc',
      d: 6,
      t: 2,
    })
    workflow.run(valid())
    workflow.updateIdentity('auth-invalidated')
    expect(workflow.exportPlan(valid())).toBeNull()
    expect(workflow.presets).toEqual([])
  })
})
