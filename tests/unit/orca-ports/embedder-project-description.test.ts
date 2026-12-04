// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/session.py.
import { describe, expect, it } from 'vitest'
import {
  describeProject,
  type DescriptionSnapshot,
} from '../../../packages/shared/src/orca-embedder/embedder-project-description'

const snapshot: DescriptionSnapshot = {
  job: 'job-1',
  name: 'fixture',
  plate: 2,
  plates: 3,
  configSource: 'project',
  settings: {
    layer_height: 0.2,
    first_layer_height: 0.3,
    pause_gcode: true,
    print_sequence: 'by layer',
    raft_layers: 0,
  },
  blocks: ['by_object'],
  entries: [
    {
      id: '42',
      name: 'body',
      item: 4,
      instance: 0,
      cut: true,
      embeddedBlock: 'by_object',
      parts: [
        {
          id: 'p1',
          name: 'Embedder magnet (embedded)',
          subtype: 'negative_part',
          positionCount: 65536,
          indexCount: 65537,
        },
        {
          id: 'p2',
          name: 'Embedder decoy (open)',
          subtype: 'model_part',
          positionCount: 0,
          indexCount: 2,
        },
      ],
    },
    {
      id: '42',
      name: 'body',
      item: 7,
      instance: 1,
      cut: false,
      embeddedBlock: 'variable_layer_height',
      parts: [],
    },
  ],
  existing: [
    {
      id: 'p1',
      object_id: '42',
      name: 'Embedder magnet (embedded)',
      label: 'magnet',
      mode: 'embedded',
    },
    {
      id: 'p3',
      object_id: '99',
      name: 'Embedder other (open)',
      label: 'other',
      mode: 'open',
    },
  ],
  pauses: [
    { plate: 2, top_z: 1.2, type: 'pause', extra: 'magnet', embedder: true },
    { plate: 1, top_z: 2, type: 'pause', extra: '', embedder: false },
  ],
}

describe('project description', () => {
  it('describes selected instances, mesh sizes, owned parts and pauses', () => {
    expect(describeProject(snapshot)).toEqual({
      job: 'job-1',
      name: 'fixture',
      plate: 2,
      plates: 3,
      config_source: 'project',
      settings: {
        layer_height: 0.2,
        first_layer_height: 0.3,
        pause_gcode: true,
        print_sequence: 'by layer',
        raft_layers: 0,
      },
      blocks: ['by_object'],
      chunk_bytes: 262144,
      objects: [
        {
          object: 0,
          id: '42',
          name: 'body',
          item: 4,
          instance: 0,
          cut: true,
          embedded_block: 'by_object',
          parts: [
            {
              part: 0,
              id: 'p1',
              name: 'Embedder magnet (embedded)',
              subtype: 'negative_part',
              embedder: true,
              vertices: 21845,
              triangles: 21845,
              pos_bytes: 262144,
              idx_bytes: 262148,
              pos_chunks: 1,
              idx_chunks: 2,
            },
            {
              part: 1,
              id: 'p2',
              name: 'Embedder decoy (open)',
              subtype: 'model_part',
              embedder: false,
              vertices: 0,
              triangles: 0,
              pos_bytes: 0,
              idx_bytes: 8,
              pos_chunks: 1,
              idx_chunks: 1,
            },
          ],
        },
        {
          object: 1,
          id: '42',
          name: 'body',
          item: 7,
          instance: 1,
          cut: false,
          embedded_block: 'variable_layer_height',
          parts: [],
        },
      ],
      existing: [
        {
          id: 'p1',
          object_id: '42',
          name: 'Embedder magnet (embedded)',
          label: 'magnet',
          mode: 'embedded',
        },
      ],
      pauses: [{ top_z: 1.2, type: 'pause', extra: 'magnet', embedder: true }],
    })
  })

  it('describes an empty plate without including parts or pauses from other plates', () => {
    expect(describeProject({ ...snapshot, plate: 3, entries: [] })).toEqual({
      job: 'job-1',
      name: 'fixture',
      plate: 3,
      plates: 3,
      config_source: 'project',
      settings: {
        layer_height: 0.2,
        first_layer_height: 0.3,
        pause_gcode: true,
        print_sequence: 'by layer',
        raft_layers: 0,
      },
      blocks: ['by_object'],
      objects: [],
      chunk_bytes: 262144,
      existing: [],
      pauses: [],
    })
  })

  it('rejects invalid or imprecise mesh sizes and accepts the largest safe byte count', () => {
    const withCount = (positionCount: number) => ({
      ...snapshot,
      entries: [
        {
          ...snapshot.entries[0]!,
          parts: [{ ...snapshot.entries[0]!.parts[0]!, positionCount }],
        },
      ],
    })
    expect(
      describeProject(withCount(2251799813685247)).objects[0]?.parts[0],
    ).toMatchObject({
      vertices: 750599937895082,
      pos_bytes: 9007199254740988,
      pos_chunks: 34359738368,
    })
    for (const count of [-1, 1.5, NaN, Infinity, 2251799813685248]) {
      expect(() => describeProject(withCount(count))).toThrow(RangeError)
    }
  })
})
