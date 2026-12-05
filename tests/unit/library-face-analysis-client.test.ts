// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  createFaceAnalysisController,
  createFaceAnalysisFetch,
  type FaceAnalysisFetch,
} from '../../apps/farm/app/utils/library-face-analysis-response.ts'
import {
  createMeshPreviewFetch,
  createMeshSelectionController,
  type MeshSelectionState,
} from '../../apps/farm/app/utils/library-mesh-selection.ts'
import { readBoundedMeshResponse } from '../../apps/farm/app/utils/library-mesh-response.ts'
import type { MeshDisplayV2DTO } from '../../packages/shared/src/print-file/library-mesh-selection.ts'

const version = '11111111-1111-4111-8111-111111111111'
const context = {
  farmId: 'farm-1',
  itemId: 'item-1',
  versionId: version,
  sourceSHA: 'a'.repeat(64),
  plate: 1,
}
const mesh: MeshDisplayV2DTO = {
  profile: 'library-mesh-selection-v2',
  units: 'mm',
  sourceSHA: context.sourceSHA,
  versionId: version,
  plate: 1,
  bedMm: { minX: 0, minY: 0, maxX: 256, maxY: 256 },
  plateOriginMm: [10, 20],
  analysis: 'requestable',
  instances: [
    {
      key: {
        root: { buildIndex: 2, objectId: '20', occurrence: 1 },
        rootPartKey: '3d/3dmodel.model',
        component: {
          kind: 'component',
          componentIndex: 1,
          partKey: '3d/3dmodel.model',
          objectId: '7',
        },
      },
      geometry: { partKey: '3d/3dmodel.model', objectId: '7' },
      platePositionsMm: [4, 6, 5, -2, 6, 5, 4, 15, 5],
      indices: [0, 1, 2, 2, 1, 0],
    },
  ],
}
const selection = {
  sourceSHA: context.sourceSHA,
  versionId: version,
  plate: 1,
  instanceKey: mesh.instances[0]!.key,
  triangleIndex: 0,
}
const ready = (): Extract<MeshSelectionState, { status: 'ready' }> => ({
  status: 'ready',
  generation: 1,
  context: { ...context },
  mesh: structuredClone(mesh),
  instance: 0,
  selection: structuredClone(selection),
  analysis: 'requestable',
})
const reply = () => ({
  ok: true,
  profile: 'library-selected-face-analysis-v1',
  units: 'mm',
  selection: structuredClone(selection),
  normal: [0, 0, 1],
  tilt: 'flat',
  centre: null,
})
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
const json = (value: unknown) =>
  new Response(JSON.stringify(value), {
    headers: { 'content-type': 'application/json' },
  })
afterEach(() => vi.useRealTimers())

describe('explicit source-bound face analysis', () => {
  test('uses the registered POST path and exact body only on explicit analyze', async () => {
    const request = vi.fn<Parameters<typeof createFaceAnalysisFetch>[0]>(
      async () => json(reply()),
    )
    const client = createFaceAnalysisController({
      fetcher: createFaceAnalysisFetch(request),
      changed: () => {},
    })
    client.setTarget(ready(), 'account-1')
    expect(request).not.toHaveBeenCalled()
    await client.analyze()
    expect(request).toHaveBeenCalledExactlyOnceWith(
      `/api/farms/farm-1/library/versions/${version}/selected-face-analysis`,
      {
        method: 'POST',
        body: {
          sha256: context.sourceSHA,
          plate: 1,
          instanceKey: selection.instanceKey,
          triangleIndex: 0,
        },
        signal: expect.any(AbortSignal),
        credentials: 'same-origin',
        redirect: 'error',
        retry: 0,
        responseType: 'stream',
        ignoreResponseError: true,
      },
    )
    expect(client.state()).toEqual({
      status: 'ready',
      normal: '0; 0; 1',
      tilt: 'Plana',
      centre: null,
    })
    client.dispose()
  })

  test.each([
    'triangle',
    'epoch',
    'farm',
    'item',
    'version',
    'hash',
    'plate',
    'instance',
    'account',
    'closed',
    'dispose',
  ])(
    'drops late success after %s, even if the same target is reselected',
    async (change) => {
      const pending = deferred<unknown>()
      const fetcher = vi.fn<FaceAnalysisFetch>(() => pending.promise)
      const client = createFaceAnalysisController({
        fetcher,
        changed: () => {},
      })
      client.setTarget(ready(), 'account-1')
      const running = client.analyze()
      let next = ready()
      switch (change) {
        case 'triangle':
          next = { ...next, selection: { ...selection, triangleIndex: 1 } }
          break
        case 'epoch':
          next = { ...next, generation: next.generation + 1 }
          break
        case 'farm':
          next = { ...next, context: { ...context, farmId: 'farm-2' } }
          break
        case 'item':
          next = { ...next, context: { ...context, itemId: 'item-2' } }
          break
        case 'version':
          next = {
            ...next,
            context: {
              ...context,
              versionId: '22222222-2222-4222-8222-222222222222',
            },
          }
          break
        case 'hash':
          next = { ...next, context: { ...context, sourceSHA: 'b'.repeat(64) } }
          break
        case 'plate':
          next = { ...next, selection: { ...selection, plate: 2 } }
          break
        case 'instance':
          next = {
            ...next,
            selection: {
              ...selection,
              instanceKey: {
                ...selection.instanceKey,
                root: { ...selection.instanceKey.root, occurrence: 2 },
              },
            },
          }
          break
      }
      if (change === 'dispose') client.dispose()
      else if (change === 'closed') client.setTarget(null)
      else
        client.setTarget(next, change === 'account' ? 'account-2' : 'account-1')
      expect(client.state().status).toBe('idle')
      if (change !== 'dispose') client.setTarget(ready(), 'account-1')
      pending.resolve(reply())
      await running
      expect(client.state().status).toBe('idle')
      expect(fetcher).toHaveBeenCalledTimes(1)
      client.dispose()
    },
  )

  test('cancel clears facts immediately and stale refusal cannot replace a newer request', async () => {
    const old = deferred<unknown>()
    const fresh = deferred<unknown>()
    const fetcher = vi
      .fn()
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(fresh.promise)
    const client = createFaceAnalysisController({ fetcher, changed: () => {} })
    client.setTarget(ready())
    const first = client.analyze()
    await client.analyze()
    expect(fetcher).toHaveBeenCalledTimes(1)
    client.cancel()
    const second = client.analyze()
    old.resolve({
      ok: false,
      code: 'analysis-unavailable',
      reason: 'internal detail',
    })
    await first
    expect(client.state()).toEqual({ status: 'loading' })
    fresh.resolve(reply())
    await second
    expect(client.state().status).toBe('ready')
    client.setTarget(ready())
    expect(client.state()).toEqual({ status: 'idle' })
    client.dispose()
  })

  test.each([
    { ...reply(), centre: [null, 0, 0] },
    { ...reply(), normal: [0, 0, 0] },
    { ...reply(), extra: true },
    { ...reply(), selection: { ...selection, triangleIndex: 1 } },
    {
      ...reply(),
      selection: {
        ...selection,
        instanceKey: { ...selection.instanceKey, rootPartKey: 'other.model' },
      },
    },
  ])('rejects invalid or mismatched DTO %#', async (value) => {
    const client = createFaceAnalysisController({
      fetcher: async () => value,
      changed: () => {},
    })
    client.setTarget(ready())
    await client.analyze()
    expect(client.state().status).toBe('error')
    client.dispose()
  })

  test('refusals are visible with local pt-BR copy, without reflecting server details', async () => {
    const client = createFaceAnalysisController({
      fetcher: async () => ({
        ok: false,
        code: 'stale-selection',
        reason: 'private detail',
      }),
      changed: () => {},
    })
    client.setTarget(ready())
    await client.analyze()
    expect(client.state()).toEqual({
      status: 'refused',
      message: 'A seleção mudou. Selecione a face novamente.',
    })
    client.dispose()
  })

  test('unavailable descriptors and absent selection never send', async () => {
    const fetcher = vi.fn()
    const client = createFaceAnalysisController({ fetcher, changed: () => {} })
    client.setTarget({ ...ready(), analysis: 'unavailable' })
    await client.analyze()
    client.setTarget({ ...ready(), selection: null })
    await client.analyze()
    expect(fetcher).not.toHaveBeenCalled()
    client.dispose()
  })

  test('deadline releases a stalled fetch without retry and ignores its eventual result', async () => {
    vi.useFakeTimers()
    const pending = deferred<unknown>()
    const fetcher = vi.fn<FaceAnalysisFetch>(() => pending.promise)
    const client = createFaceAnalysisController({ fetcher, changed: () => {} })
    client.setTarget(ready())
    const running = client.analyze()
    await vi.advanceTimersByTimeAsync(5000)
    await running
    expect(client.state()).toEqual({
      status: 'error',
      message: 'A análise demorou demais. Nenhum dado foi alterado.',
    })
    expect(fetcher.mock.calls[0]![2].aborted).toBe(true)
    pending.resolve(reply())
    await Promise.resolve()
    expect(client.state().status).toBe('error')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    client.dispose()
  })

  test('deadline cancels a stalled response reader', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    const response = new Response(new ReadableStream({ cancel }))
    const client = createFaceAnalysisController({
      fetcher: createFaceAnalysisFetch(async () => response),
      changed: () => {},
    })
    client.setTarget(ready())
    const running = client.analyze()
    await vi.advanceTimersByTimeAsync(5000)
    await running
    expect(client.state().status).toBe('error')
    expect(cancel).toHaveBeenCalledOnce()
    expect(response.body!.locked).toBe(false)
    client.dispose()
  })
})

describe('bounded stream and v2 opt-in', () => {
  test.each([undefined, '1'])(
    'rejects actual overbudget bytes before parsing with declared length %s',
    async (length) => {
      const cancel = vi.fn()
      const response = new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(16_385).fill(32))
          },
          cancel,
        }),
        { headers: length ? { 'content-length': length } : {} },
      )
      const fetcher = createFaceAnalysisFetch(async () => response)
      await expect(
        fetcher(
          '/unused',
          {
            sha256: context.sourceSHA,
            plate: 1,
            instanceKey: selection.instanceKey,
            triangleIndex: 0,
          },
          new AbortController().signal,
        ),
      ).rejects.toThrow()
      expect(cancel).toHaveBeenCalledOnce()
      expect(response.body!.locked).toBe(false)
    },
  )

  test('rejects an oversized declared length before reading and cancels the body', async () => {
    const cancel = vi.fn()
    const pull = vi.fn()
    const response = new Response(
      new ReadableStream({ pull, cancel }, { highWaterMark: 0 }),
      { headers: { 'content-length': '16385' } },
    )
    await expect(
      readBoundedMeshResponse(response, new AbortController().signal, 16384),
    ).rejects.toThrow()
    expect(pull).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledOnce()
  })

  test.each([new Uint8Array([0xff]), new TextEncoder().encode('{"ok":true')])(
    'rejects invalid UTF-8 or JSON before DTO publication',
    async (bytes) => {
      const client = createFaceAnalysisController({
        fetcher: createFaceAnalysisFetch(async () => new Response(bytes)),
        changed: () => {},
      })
      client.setTarget(ready())
      await client.analyze()
      expect(client.state().status).toBe('error')
      client.dispose()
    },
  )

  test('lower-only reader preserves the 1 MiB mesh default', async () => {
    const body = JSON.stringify('x'.repeat(20_000))
    const signal = new AbortController().signal
    await expect(
      readBoundedMeshResponse(new Response(body), signal),
    ).resolves.toBe('x'.repeat(20_000))
    await expect(
      readBoundedMeshResponse(new Response(body), signal, 16_384),
    ).rejects.toThrow()
    await expect(
      readBoundedMeshResponse(json({}), signal, 1_048_577),
    ).rejects.toThrow()
  })

  test('mesh controller events synchronously clear facts and invalidate pending view/selection replies', async () => {
    const pending = deferred<unknown>()
    const analysis = createFaceAnalysisController({
      fetcher: () => pending.promise,
      changed: () => {},
    })
    const controller = createMeshSelectionController({
      profile: 'library-mesh-selection-v2',
      fetcher: async () => ({ ok: true, mesh }),
      changed: () => analysis.setTarget(controller.state()),
    })
    controller.setContext(context)
    await controller.load()
    controller.selectTriangle(0)
    const running = analysis.analyze()
    controller.setView('side')
    expect(analysis.state()).toEqual({ status: 'idle' })
    controller.selectTriangle(1)
    controller.selectTriangle(0)
    pending.resolve(reply())
    await running
    expect(analysis.state()).toEqual({ status: 'idle' })
    controller.dispose()
    analysis.dispose()
  })

  test('default mesh controller and adapter retain the v1 request and response', async () => {
    const legacyMesh = {
      ...mesh,
      profile: 'library-mesh-selection-v1' as const,
      analysis: 'unavailable' as const,
    }
    const request = vi.fn<Parameters<typeof createMeshPreviewFetch>[0]>(
      async () => json({ ok: true, mesh: legacyMesh }),
    )
    const controller = createMeshSelectionController({
      fetcher: createMeshPreviewFetch(request),
      changed: () => {},
    })
    controller.setContext(context)
    await controller.load()
    expect(request.mock.calls[0]![1].body).toEqual({
      sha256: context.sourceSHA,
      plate: 1,
    })
    expect(controller.state()).toMatchObject({
      status: 'ready',
      analysis: 'unavailable',
      mesh: legacyMesh,
    })
    controller.dispose()
  })

  test('opts into v2 explicitly through the real preview adapter and controller', async () => {
    const request = vi.fn<Parameters<typeof createMeshPreviewFetch>[0]>(
      async () => json({ ok: true, mesh }),
    )
    const controller = createMeshSelectionController({
      profile: 'library-mesh-selection-v2',
      fetcher: createMeshPreviewFetch(request),
      changed: () => {},
    })
    controller.setContext(context)
    await controller.load()
    expect(request.mock.calls[0]).toEqual([
      `/api/farms/farm-1/library/versions/${version}/mesh-preview`,
      {
        method: 'POST',
        body: {
          sha256: context.sourceSHA,
          plate: 1,
          profile: 'library-mesh-selection-v2',
        },
        signal: expect.any(AbortSignal),
      },
    ])
    expect(controller.state().status).toBe('ready')
    controller.selectTriangle(0)
    const state = controller.state()
    expect(state.status === 'ready' && state.analysis).toBe('requestable')
    controller.dispose()
    const legacy = createMeshPreviewFetch(request)
    await expect(
      legacy(
        '/unused',
        { sha256: context.sourceSHA, plate: 1 },
        new AbortController().signal,
      ),
    ).rejects.toThrow()
  })
})
