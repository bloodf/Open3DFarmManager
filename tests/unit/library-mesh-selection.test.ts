// SPDX-License-Identifier: AGPL-3.0-or-later
// Mesh selection consumer: literal design fixture through the exported pure
// projection/picking/card API and the real controller with deferred fetches.

import { describe, expect, test } from 'vitest'
import {
  FACE_PAGE_SIZE,
  createMeshPreviewFetch,
  createMeshSelectionController,
  faceCard,
  faceKey,
  facePage,
  matchesFaceKey,
  pickFaces,
  projectTriangle,
  projectionViewBox,
  selectFace,
  type MeshContext,
  type MeshDisplayDTO,
  type MeshDisplayResponse,
  type MeshPreviewFetch,
  type MeshSelectionState,
} from '../../apps/farm/app/utils/library-mesh-selection.ts'

const SHA = 'a'.repeat(64)
const VERSION = '11111111-1111-4111-8111-111111111111'
const ROOT = { buildIndex: 2, objectId: '20', occurrence: 1 }
const PART = '3d/3dmodel.model'
const component = (componentIndex: number) => ({
  kind: 'component' as const,
  componentIndex,
  partKey: PART,
  objectId: '7',
})
const instance = (componentIndex: number, indices = [0, 1, 2]) => ({
  key: {
    root: { ...ROOT },
    rootPartKey: PART,
    component: component(componentIndex),
  },
  geometry: { partKey: PART, objectId: '7' },
  platePositionsMm: [4, 6, 5, -2, 6, 5, 4, 15, 5],
  indices,
})
const mesh = (
  instances = [instance(1), instance(2)],
  over: Partial<MeshDisplayDTO> = {},
): MeshDisplayDTO => ({
  profile: 'library-mesh-selection-v1',
  units: 'mm',
  sourceSHA: SHA,
  versionId: VERSION,
  plate: 1,
  bedMm: { minX: 0, minY: 0, maxX: 256, maxY: 256 },
  plateOriginMm: [10, 20],
  analysis: 'unavailable',
  instances,
  ...over,
})
const CONTEXT: MeshContext = {
  farmId: 'farm-1',
  itemId: 'item-1',
  versionId: VERSION,
  sourceSHA: SHA,
  plate: 1,
}

function deferred() {
  let resolve!: (value: MeshDisplayResponse) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<MeshDisplayResponse>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  return { promise, resolve, reject }
}

function harness() {
  const calls: { url: string; body: unknown; signal: AbortSignal }[] = []
  const pending: ReturnType<typeof deferred>[] = []
  const fetcher: MeshPreviewFetch = (url, body, signal) => {
    calls.push({ url, body, signal })
    const next = deferred()
    pending.push(next)
    return next.promise
  }
  let changes = 0
  const controller = createMeshSelectionController({
    fetcher,
    changed: () => {
      changes += 1
    },
  })
  return { controller, calls, pending, changes: () => changes }
}

async function readyController(dto = mesh()) {
  const h = harness()
  h.controller.setContext(CONTEXT)
  const load = h.controller.load()
  h.pending[0]!.resolve({ ok: true, mesh: dto })
  await load
  return h
}

describe('pure projection, picking and selection', () => {
  test('projects the literal plate positions without another transform', () => {
    expect(projectTriangle(mesh(), 0, 0, 'top')).toEqual([
      [4, -6],
      [-2, -6],
      [4, -15],
    ])
    expect(projectTriangle(mesh(), 0, 0, 'front')).toEqual([
      [4, -5],
      [-2, -5],
      [4, -5],
    ])
    expect(projectTriangle(mesh(), 0, 0, 'side')).toEqual([
      [6, -5],
      [6, -5],
      [15, -5],
    ])
  })

  test('picks every containing triangle, never the nearest one', () => {
    expect(pickFaces(mesh(), 0, 'top', [3, -7])).toEqual([0])
    expect(pickFaces(mesh(), 0, 'top', [20, -20])).toEqual([])
    expect(pickFaces(mesh(), 0, 'front', [3, -5])).toEqual([])
    const overlap = mesh([instance(1, [0, 1, 2, 0, 1, 2])])
    expect(pickFaces(overlap, 0, 'top', [3, -7])).toEqual([0, 1])
  })

  test('selects with the complete identity and the original index', () => {
    expect(selectFace(mesh(), 0, 0)).toEqual({
      sourceSHA: SHA,
      versionId: VERSION,
      plate: 1,
      instanceKey: {
        root: { buildIndex: 2, objectId: '20', occurrence: 1 },
        rootPartKey: '3d/3dmodel.model',
        component: {
          kind: 'component',
          componentIndex: 1,
          partKey: '3d/3dmodel.model',
          objectId: '7',
        },
      },
      triangleIndex: 0,
    })
    expect(selectFace(mesh(), 1, 0).instanceKey.component).toEqual({
      kind: 'component',
      componentIndex: 2,
      partKey: '3d/3dmodel.model',
      objectId: '7',
    })
    const overlap = mesh([instance(1, [0, 1, 2, 0, 1, 2])])
    const second = facePage(overlap, 0, 1, [0, 1]).cards[1]!
    expect(selectFace(overlap, 0, second.triangleIndex).triangleIndex).toBe(1)
    expect(second.description).toBe(
      facePage(overlap, 0, 1).cards[0]!.description,
    )
  })

  test('rejects out-of-range instances, triangles and indices before access', () => {
    expect(() => selectFace(mesh(), 0, 1)).toThrow(RangeError)
    expect(() => selectFace(mesh(), 0, -1)).toThrow(RangeError)
    expect(() => selectFace(mesh(), 0, 0.5)).toThrow(RangeError)
    expect(() => selectFace(mesh(), 2, 0)).toThrow(RangeError)
    expect(() =>
      projectTriangle(mesh([instance(1, [0, 1, 3])]), 0, 0, 'top'),
    ).toThrow(RangeError)
  })

  test('describes the card with literal centre, area and winding normal', () => {
    const card = faceCard(mesh(), 0, 0)
    expect(card.triangleIndex).toBe(0)
    expect(card.centreMm).toEqual([2, 9, 5])
    expect(card.areaMm2).toBe(27)
    expect(card.windingNormal).toEqual([0, 0, -1])
    expect(card.label).toBe('Face 1')
  })

  test('fits a finite viewBox and gives a zero span a 1 mm display span', () => {
    const box = projectionViewBox(mesh(), 0, 'front')
    expect(box.every(Number.isFinite)).toBe(true)
    expect(box[2]).toBeGreaterThan(6)
    expect(box[3]).toBeGreaterThanOrEqual(1)
  })

  test('reaches every one of 2048 triangles through pages exactly once', () => {
    const indices = Array.from({ length: 2048 }, () => [0, 1, 2]).flat()
    const big = mesh([instance(1, indices)])
    const seen: number[] = []
    let page = 1
    let current = facePage(big, 0, page)
    expect(current.pageCount).toBe(Math.ceil(2048 / FACE_PAGE_SIZE))
    for (;;) {
      expect(current.cards.length).toBeLessThanOrEqual(FACE_PAGE_SIZE)
      seen.push(...current.cards.map((card) => card.triangleIndex))
      if (!current.hasNextPage) break
      current = facePage(big, 0, ++page)
    }
    expect(seen).toEqual(Array.from({ length: 2048 }, (_, i) => i))
  })
})

describe('createMeshSelectionController', () => {
  test('loads only on explicit request with the exact URL and body', async () => {
    const h = harness()
    h.controller.setContext(CONTEXT)
    expect(h.calls).toHaveLength(0)
    const load = h.controller.load()
    expect(h.controller.state().status).toBe('loading')
    expect(h.calls[0]!.url).toBe(
      `/api/farms/farm-1/library/versions/${VERSION}/mesh-preview`,
    )
    expect(h.calls[0]!.body).toEqual({ sha256: SHA, plate: 1 })
    h.pending[0]!.resolve({ ok: true, mesh: mesh() })
    await load
    const state = h.controller.state()
    expect(state.status).toBe('ready')
    if (state.status !== 'ready') return
    expect(state.selection).toBeNull()
    expect(state.analysis).toBe('unavailable')
    expect(h.calls).toHaveLength(1)
  })

  test('selects the original triangle per instance and keeps analysis unavailable', async () => {
    const { controller } = await readyController()
    controller.selectInstance(1)
    controller.selectTriangle(0)
    const state = controller.state()
    if (state.status !== 'ready') throw new Error('not ready')
    expect(state.selection?.instanceKey.component).toMatchObject({
      componentIndex: 2,
    })
    expect(state.selection?.triangleIndex).toBe(0)
    expect(state.analysis).toBe('unavailable')
    controller.selectTriangle(5)
    controller.selectTriangle(-1)
    const after = controller.state()
    expect(after.status === 'ready' && after.selection?.triangleIndex).toBe(0)
    controller.selectInstance(0)
    const switched = controller.state()
    expect(switched.status === 'ready' && switched.selection).toBeNull()
  })

  for (const swap of ['cancel', 'context', 'dispose'] as const)
    test(`never publishes an old response after ${swap}`, async () => {
      const h = harness()
      h.controller.setContext(CONTEXT)
      const load = h.controller.load()
      const signal = h.calls[0]!.signal
      if (swap === 'cancel') h.controller.cancel()
      if (swap === 'context') h.controller.setContext({ ...CONTEXT, plate: 2 })
      if (swap === 'dispose') h.controller.dispose()
      expect(signal.aborted).toBe(true)
      const before = h.changes()
      h.pending[0]!.resolve({ ok: true, mesh: mesh() })
      await load
      expect(h.changes()).toBe(before)
      expect(h.controller.state().status).not.toBe('ready')
      if (swap === 'cancel')
        expect(h.controller.state()).toMatchObject({
          status: 'refused',
          kind: 'aborted',
        })
    })

  test('a stale DOM key from an older instance generation never selects', async () => {
    const { controller } = await readyController()
    const old = faceKey(controller.state(), 0)!
    controller.selectInstance(1)
    expect(matchesFaceKey(controller.state(), old, 0)).toBe(false)
    expect(
      matchesFaceKey(controller.state(), faceKey(controller.state(), 0)!, 0),
    ).toBe(true)
    expect(
      matchesFaceKey(controller.state(), faceKey(controller.state(), 0)!, 1),
    ).toBe(false)
  })

  test('every identity field is significant in the face key', async () => {
    const { controller } = await readyController()
    const state = controller.state() as Extract<
      MeshSelectionState,
      { status: 'ready' }
    >
    const current = faceKey(state, 0)!
    const variants: MeshDisplayDTO[] = [
      mesh(undefined, { sourceSHA: 'b'.repeat(64) }),
      mesh(undefined, { versionId: '22222222-2222-4222-8222-222222222222' }),
      mesh(undefined, { plate: 2 }),
      mesh([
        {
          ...instance(1),
          key: { ...instance(1).key, root: { ...ROOT, occurrence: 2 } },
        },
      ]),
      mesh([
        {
          ...instance(1),
          key: { ...instance(1).key, rootPartKey: '3d/other.model' },
        },
      ]),
      mesh([
        {
          ...instance(1),
          key: {
            ...instance(1).key,
            component: { ...component(1), objectId: '8' },
          },
        },
      ]),
    ]
    for (const variant of variants)
      expect(faceKey({ ...state, mesh: variant }, 0)).not.toBe(current)
  })

  test('refuses a response bound to another digest, version or plate', async () => {
    for (const over of [
      { sourceSHA: 'b'.repeat(64) },
      { versionId: '22222222-2222-4222-8222-222222222222' },
      { plate: 2 },
    ]) {
      const h = harness()
      h.controller.setContext(CONTEXT)
      const load = h.controller.load()
      h.pending[0]!.resolve({ ok: true, mesh: mesh(undefined, over) })
      await load
      expect(h.controller.state()).toMatchObject({
        status: 'refused',
        kind: 'changed',
      })
    }
  })

  test('maps refusals and malformed replies to honest states without retry', async () => {
    const cases: [unknown, string][] = [
      [{ ok: false, code: 'empty-plate', reason: 'Placa vazia.' }, 'empty'],
      [{ ok: false, code: 'limit-exceeded', reason: 'Limite.' }, 'large'],
      [{ ok: false, code: 'response-too-large', reason: 'Limite.' }, 'large'],
      [
        { ok: false, code: 'degenerate-geometry', reason: 'Inválida.' },
        'unsafe',
      ],
      [
        { ok: false, code: 'unsupported-object', reason: 'Sem suporte.' },
        'unsupported',
      ],
      [{ ok: false, code: 'storage-unavailable', reason: 'Falha.' }, 'unknown'],
      [{ ok: true, mesh: { ...mesh(), profile: 'other' } }, 'unknown'],
      [{ ok: true, mesh: { ...mesh(), analysis: 'available' } }, 'unknown'],
    ]
    for (const [reply, kind] of cases) {
      const h = harness()
      h.controller.setContext(CONTEXT)
      const load = h.controller.load()
      h.pending[0]!.resolve(reply as MeshDisplayResponse)
      await load
      expect(h.controller.state()).toMatchObject({ status: 'refused', kind })
      expect(h.calls).toHaveLength(1)
    }
    const h = harness()
    h.controller.setContext({ ...CONTEXT, sourceSHA: 'nothex' })
    await h.controller.load()
    expect(h.controller.state()).toMatchObject({
      status: 'refused',
      kind: 'invalid',
    })
    expect(h.calls).toHaveLength(0)
  })
})

describe('createMeshPreviewFetch', () => {
  test('reads the actual stream before validation and rejects oversize bodies', async () => {
    const ok = createMeshPreviewFetch(
      async () => new Response(JSON.stringify({ ok: true, mesh: mesh() })),
    )
    const signal = new AbortController().signal
    await expect(
      ok('/x', { sha256: SHA, plate: 1 }, signal),
    ).resolves.toMatchObject({
      ok: true,
    })
    const huge = createMeshPreviewFetch(
      async () =>
        new Response(' '.repeat(1_048_577), {
          headers: { 'content-length': '2' },
        }),
    )
    await expect(
      huge('/x', { sha256: SHA, plate: 1 }, signal),
    ).rejects.toThrow()
    const malformed = createMeshPreviewFetch(
      async () => new Response('{"ok":true}'),
    )
    await expect(
      malformed('/x', { sha256: SHA, plate: 1 }, signal),
    ).rejects.toThrow()
  })

  test('an oversized stream never makes the controller ready', async () => {
    const controller = createMeshSelectionController({
      fetcher: createMeshPreviewFetch(
        async () => new Response(' '.repeat(1_048_577)),
      ),
      changed: () => {},
    })
    controller.setContext(CONTEXT)
    await controller.load()
    expect(controller.state()).toMatchObject({
      status: 'refused',
      kind: 'unknown',
    })
  })
})

describe('finite display and view gesture boundaries', () => {
  test('refuses an accepted huge finite DTO before publishing geometry', async () => {
    const dto = mesh([
      {
        ...instance(1),
        platePositionsMm: [-1e308, 0, 0, 1e308, 0, 0, 1e308, 1e308, 0],
      },
    ])
    const original = structuredClone(dto)
    const { controller } = await readyController(dto)
    expect(controller.state()).toMatchObject({
      status: 'refused',
      kind: 'unsafe',
    })
    expect(controller.state()).not.toHaveProperty('selection')
    expect(dto).toEqual(original)
    expect(() => projectionViewBox(dto, 0, 'top')).toThrow(RangeError)
    expect(() => faceCard(dto, 0, 0)).toThrow(RangeError)
    expect(pickFaces(dto, 0, 'top', [0, 0])).toEqual([])
  })

  test('rejects overflow hits and keeps a finite degenerate projection', async () => {
    const dto = mesh([
      { ...instance(1), platePositionsMm: [2, 3, 4, 2, 3, 4, 2, 3, 4] },
    ])
    const { controller } = await readyController(dto)
    expect(controller.state().status).toBe('ready')
    expect(projectionViewBox(dto, 0, 'top')).toEqual([1.45, -3.55, 1.1, 1.1])
    expect(faceCard(dto, 0, 0)).toMatchObject({
      centreMm: [2, 3, 4],
      areaMm2: 0,
      windingNormal: null,
    })
    expect(pickFaces(dto, 0, 'top', [2, -3])).toEqual([])
    expect(pickFaces(mesh(), 0, 'top', [1e308, -1e308])).toEqual([])
  })

  test('invalidates old view keys while retaining the canonical selected face', async () => {
    const { controller } = await readyController()
    controller.selectTriangle(0)
    const before = controller.state()
    const key = faceKey(before, 0)!
    controller.setView('front')
    const after = controller.state()
    expect(matchesFaceKey(after, key, 0)).toBe(false)
    expect(after.status === 'ready' && after.selection).toEqual(
      before.status === 'ready' && before.selection,
    )
    const frontKey = faceKey(after, 0)!
    controller.setView('top')
    expect(matchesFaceKey(controller.state(), key, 0)).toBe(false)
    expect(matchesFaceKey(controller.state(), frontKey, 0)).toBe(false)
    expect(
      matchesFaceKey(controller.state(), faceKey(controller.state(), 0)!, 0),
    ).toBe(true)
    controller.dispose()
  })
})
