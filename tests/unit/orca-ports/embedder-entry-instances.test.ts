// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

import { describe, expect, it } from 'vitest'
import { entryInstances } from '../../../packages/shared/src/orca-embedder/embedder-entry-instances'

describe('embedder plate entries', () => {
  it('keeps selected item and part order, instance counts, observations and progress', () => {
    const items = [
      { index: 0, objectId: 'a', plate: 2 },
      { index: 1, objectId: 'a', plate: 1 },
      { index: 2, objectId: 'b', plate: 2 },
      { index: 3, objectId: 'a', plate: 2 },
    ]
    const a = { id: 'a', parts: ['outer', 'cut'] }
    const b = { id: 'b', parts: ['solid'] }
    const progress: number[][] = []
    const entries = entryInstances({
      items,
      objects: new Map([
        ['a', a],
        ['b', b],
      ]),
      plate: 2,
      plateMesh: (item, part) => `${item.index}:${part}`,
      progress: (done, total) => progress.push([done, total]),
    })
    expect(entries).toEqual([
      { item: items[0], obj: a, instance: 0, meshes: ['0:outer', '0:cut'] },
      { item: items[2], obj: b, instance: 0, meshes: ['2:solid'] },
      { item: items[3], obj: a, instance: 1, meshes: ['3:outer', '3:cut'] },
    ])
    expect(progress).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ])
  })

  it('returns an empty plate and retains entries without parts', () => {
    const item = { objectId: 'empty', plate: 1 }
    const obj = { id: 'empty', parts: [] as string[] }
    const progress: number[][] = []
    const args = {
      items: [item],
      objects: new Map([['empty', obj]]),
      plateMesh: (_item: typeof item, part: string) => part,
      progress: (done: number, total: number) => progress.push([done, total]),
    }
    expect(entryInstances({ ...args, plate: 2 })).toEqual([])
    expect(progress).toEqual([])
    expect(entryInstances({ ...args, plate: 1 })).toEqual([
      { item, obj, instance: 0, meshes: [] },
    ])
    expect(progress).toEqual([[1, 1]])
  })

  it('rejects a missing selected object but ignores a missing object on another plate', () => {
    const args = {
      items: [{ objectId: 'missing', plate: 1 }],
      objects: new Map<string, { id: string; parts: string[] }>(),
      plateMesh: (_item: { objectId: string; plate: number }, part: string) =>
        part,
    }
    expect(entryInstances({ ...args, plate: 2 })).toEqual([])
    expect(() => entryInstances({ ...args, plate: 1 })).toThrow(
      'Unknown object: missing',
    )
  })

  it('propagates stale observation failures before reporting progress for the item', () => {
    const progress: number[][] = []
    expect(() =>
      entryInstances({
        items: [{ objectId: 'a', plate: 1 }],
        objects: new Map([['a', { id: 'a', parts: ['part'] }]]),
        plate: 1,
        plateMesh: () => {
          throw new Error('stale_job')
        },
        progress: (done, total) => progress.push([done, total]),
      }),
    ).toThrow('stale_job')
    expect(progress).toEqual([])
  })
})
