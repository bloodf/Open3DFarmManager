// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  globalBlocks,
  objectBlock,
  sessionSettings,
} from '../../../packages/shared/src/orca-embedder/embedder-session-blocks'

const job = {
  settings: {
    layer_height: '0.2',
    initial_layer_print_height: '0.25',
    machine_pause_gcode: 'M600',
    print_sequence: 'by layer',
    raft_layers: '0',
  },
  plate: 1,
  items: [{ objectId: 'a', plate: 1 }],
  layers: {
    profile: false,
    objects: new Map([['a', { index: 4 }]]),
    ranges: new Set<number>(),
  },
}

describe('embedder session settings and blocks', () => {
  it('derives settings and permits an ordinary object', () => {
    expect(sessionSettings(job.settings)).toEqual({
      layer_height: 0.2,
      first_layer_height: 0.25,
      pause_gcode: true,
      print_sequence: 'by layer',
      raft_layers: 0,
    })
    expect(globalBlocks(job)).toEqual([])
    expect(objectBlock(job, 'a')).toBeNull()
  })

  it('applies source numeric conversion, including invalid and fractional raft settings', () => {
    expect(
      sessionSettings({
        layer_height: '1_0.5e-1',
        initial_layer_print_height: '0x10',
        raft_layers: '0.99',
        machine_pause_gcode: ' \n',
      }),
    ).toEqual({
      layer_height: 1.05,
      first_layer_height: null,
      pause_gcode: false,
      print_sequence: 'by layer',
      raft_layers: 0,
    })
    expect(
      sessionSettings({
        layer_height: 'Infinity',
        initial_layer_print_height: 'NaN',
        raft_layers: '-1.9',
      }),
    ).toEqual({
      layer_height: null,
      first_layer_height: null,
      pause_gcode: false,
      print_sequence: 'by layer',
      raft_layers: -1,
    })
    expect(
      globalBlocks({
        ...job,
        settings: { ...job.settings, raft_layers: '1.01' },
      }),
    ).toEqual(['raft'])
  })

  it('orders global refusals and gives plate metadata precedence', () => {
    const blocked = {
      ...job,
      settings: {
        ...job.settings,
        print_sequence: ' BY OBJECT ',
        machine_pause_gcode: '',
        raft_layers: '2',
      },
    }
    expect(globalBlocks(blocked)).toEqual([
      'by_object',
      'no_pause_gcode',
      'raft',
    ])
    expect(objectBlock(blocked, 'missing')).toBe('by_object')
    expect(globalBlocks({ ...blocked, plateSequence: 'by layer' })).toEqual([
      'no_pause_gcode',
      'raft',
    ])
    expect(globalBlocks({ ...blocked, plateSequence: '' })).toEqual([
      'by_object',
      'no_pause_gcode',
      'raft',
    ])
    expect(globalBlocks({ ...blocked, plateSequence: ' ' })).toEqual([
      'no_pause_gcode',
      'raft',
    ])
  })

  it('prefers other-plate instances to variable layers and rejects stale objects', () => {
    const changed = {
      ...job,
      items: [...job.items, { objectId: 'a', plate: 2 }],
      layers: { ...job.layers, ranges: new Set([4]) },
    }
    expect(objectBlock(changed, 'a')).toBe('instances_other_plate')
    expect(objectBlock({ ...changed, items: job.items }, 'a')).toBe(
      'variable_layer_height',
    )
    expect(() => objectBlock(job, 'missing')).toThrow('Unknown object: missing')
    expect(
      objectBlock(
        { ...job, layers: { ...job.layers, profile: true } },
        'missing',
      ),
    ).toBe('variable_layer_height')
  })
})
