// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it, vi } from 'vitest'
import {
  BedMeshRefused,
  bedMeshQueryWire,
  bedMeshScript,
  bedMeshSupported,
  parseBedMeshState,
  refuseBedMesh,
} from '../../packages/connector/src/moonraker/control-bed-mesh.ts'

/** A fake `printer.objects.query` reply; nothing here opens a connection. */
const reply = (mesh: Record<string, unknown> = {}) => ({
  eventtime: 1,
  status: {
    webhooks: { state: 'ready' },
    print_stats: { state: 'standby' },
    toolhead: { homed_axes: 'xyz' },
    bed_mesh: { profiles: { cold: {} }, mesh_matrix: [[0.1, 0.2]], ...mesh },
  },
})

const refusalOf = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(BedMeshRefused)
    return (error as BedMeshRefused).refusal
  }
  return undefined
}

describe('a printer with no active mesh', () => {
  // Klipper's bed_mesh status reports `[[]]`, not `[]`, when no mesh is active.
  it.each([[[]], [[[]]], [[[], []]]])(
    'has nothing to save when mesh_matrix is %j',
    (mesh_matrix) => {
      const state = parseBedMeshState(reply({ mesh_matrix }))
      expect(state.hasMesh).toBe(false)
      expect(
        refusalOf(() => refuseBedMesh({ op: 'save', profile: 'new' }, state)),
      ).toBe('state')
    },
  )

  it('can still calibrate, load, remove and clear', () => {
    const state = parseBedMeshState(reply({ mesh_matrix: [[]] }))
    for (const args of [
      { op: 'calibrate' },
      { op: 'load', profile: 'cold' },
      { op: 'remove', profile: 'cold' },
      { op: 'clear' },
    ])
      expect(
        refusalOf(() => refuseBedMesh(args, state)),
        JSON.stringify(args),
      ).toBeUndefined()
  })

  it('can save once a mesh has points', () => {
    const state = parseBedMeshState(reply())
    expect(state.hasMesh).toBe(true)
    expect(
      refusalOf(() => refuseBedMesh({ op: 'save', profile: 'new' }, state)),
    ).toBeUndefined()
  })
})

describe('malformed bed mesh replies', () => {
  it.each([
    ['a flat matrix', { mesh_matrix: [0.1, 0.2] }],
    ['a row that is not a list', { mesh_matrix: [[0.1], 0.2] }],
    ['a null row', { mesh_matrix: [[0.1], null] }],
    ['a text point in a later row', { mesh_matrix: [[0.1], ['0.2']] }],
    ['a null point', { mesh_matrix: [[0.1, null]] }],
    ['a non-finite point', { mesh_matrix: [[Number.NaN]] }],
    ['a nested point', { mesh_matrix: [[[0.1]]] }],
    ['a null matrix', { mesh_matrix: null }],
    ['a missing matrix', { mesh_matrix: undefined }],
    ['a profile list', { profiles: ['cold'] }],
    ['null profiles', { profiles: null }],
    ['missing profiles', { profiles: undefined }],
  ])('refuses %s as unknown state', (_label, mesh) => {
    expect(refusalOf(() => parseBedMeshState(reply(mesh)))).toBe('state')
  })

  it.each(['webhooks', 'print_stats', 'toolhead', 'bed_mesh'] as const)(
    'refuses a reply without %s',
    (object) => {
      const { status } = reply()
      expect(
        refusalOf(() =>
          parseBedMeshState({ status: { ...status, [object]: undefined } }),
        ),
      ).toBe('state')
    },
  )

  it.each([undefined, 'ok', [], {}, { status: null }])(
    'refuses the reply %j',
    (result) => {
      expect(refusalOf(() => parseBedMeshState(result))).toBe('state')
    },
  )
})

describe('unsupported bed mesh requests', () => {
  it.each([
    undefined,
    [],
    ['toolhead'],
    ['bed_mesh default'],
    ['BED_MESH'],
    ['bed_screws'],
  ])('does not support the object list %j', (objects) => {
    expect(bedMeshSupported(objects)).toBe(false)
  })

  it.each([
    undefined,
    null,
    'calibrate',
    { op: 'probe' },
    { op: 'CALIBRATE' },
    { op: 'save', profile: 'cold', script: 'G28' },
    { op: 'load', profile: 'cold\n' },
  ])('builds no script and permits nothing for %j', (args) => {
    expect(refusalOf(() => bedMeshScript(args))).toBe('invalid-command')
    expect(
      refusalOf(() => refuseBedMesh(args, parseBedMeshState(reply()))),
    ).toBe('invalid-command')
  })
})

describe('the bed mesh state read', () => {
  it('is a single read-only object query, never a script or movement', () => {
    const send = vi.fn<(wire: string) => void>()
    send(bedMeshQueryWire(11))
    expect(send).toHaveBeenCalledOnce()
    expect(JSON.parse(send.mock.calls[0]![0])).toEqual({
      jsonrpc: '2.0',
      id: 11,
      method: 'printer.objects.query',
      params: {
        objects: {
          webhooks: ['state'],
          print_stats: ['state'],
          toolhead: ['homed_axes'],
          bed_mesh: ['profiles', 'mesh_matrix'],
        },
      },
    })
  })
})
