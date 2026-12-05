// SPDX-License-Identifier: AGPL-3.0-or-later
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BoundLibraryMesh } from '../../apps/farm/server/utils/library/organizer-mesh.ts'
import type { MeshPreviewInput } from '../../apps/farm/server/utils/library/mesh-preview-route.ts'
import {
  parseMeshDisplayResponse,
  type MeshDisplayV2DTO,
  type MeshDisplayDTO,
} from '../../packages/shared/src/print-file/library-mesh-selection.ts'

const hooks = vi.hoisted(() => ({
  open: vi.fn(),
  dispose: vi.fn(),
  read: vi.fn(),
  facts: vi.fn(),
  workers: 0,
  failTermination: false,
}))
vi.mock('node:worker_threads', () => ({
  // Synthetic transport only. No real worker or packaged asset is launched.
  Worker: class extends EventEmitter {
    constructor() {
      super()
      hooks.workers++
      queueMicrotask(() => this.emit('error', new Error('synthetic failure')))
    }
    postMessage() {}
    async terminate() {
      if (hooks.failTermination)
        throw new Error('synthetic termination failure')
      this.emit('exit', 0)
      return 0
    }
  },
}))
vi.mock(
  '../../apps/farm/server/utils/library/organizer-source.ts',
  async (original) => ({
    ...(await original<
      typeof import('../../apps/farm/server/utils/library/organizer-source.ts')
    >()),
    openVerifiedLibrarySource: hooks.open,
    disposeVerifiedSource: hooks.dispose,
    verifiedSourceFacts: hooks.facts,
  }),
)
vi.mock(
  '../../apps/farm/server/utils/library/organizer-mesh.ts',
  async (original) => ({
    ...(await original<
      typeof import('../../apps/farm/server/utils/library/organizer-mesh.ts')
    >()),
    readVerifiedLibraryMesh: hooks.read,
  }),
)

import {
  createSelectedFaceExecutor,
  selectedFaceExecutor,
  selectedFaceAnalysisAvailability,
  resolvePackagedSelectedFaceWorker,
} from '../../apps/farm/server/utils/library/selected-face-executor.ts'
import {
  meshPreview,
  readMeshPreviewBody,
  serializeMeshDisplay,
} from '../../apps/farm/server/utils/library/mesh-preview-route.ts'

const sha256 = 'a'.repeat(64)
const versionId = '11111111-1111-4111-8111-111111111111'
const mesh = (): BoundLibraryMesh => ({
  profile: 'library-mesh-v1',
  baseProfile: 'plate-model-v1',
  units: 'mm',
  binding: 'verified-source',
  sourceSHA: sha256,
  versionId,
  plate: 1,
  bedMm: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
  plateOriginMm: [0, 0],
  geometries: [
    {
      partKey: '3d/model.model',
      objectId: '1',
      positionsMm: [0, 0, 0, 3, 0, 0, 0, 3, 0],
      indices: [0, 1, 2],
    },
  ],
  instances: [
    {
      key: {
        root: { buildIndex: 0, objectId: '1', occurrence: 0 },
        rootPartKey: '3d/model.model',
        component: { kind: 'direct' },
      },
      geometryIndex: 0,
      buildTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      componentTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      worldTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      plateTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      platePositionsMm: [0, 0, 0, 3, 0, 0, 0, 3, 0],
    },
  ],
})
function fixture(): { ok: true; mesh: MeshDisplayDTO } {
  return {
    ok: true,
    mesh: {
      profile: 'library-mesh-selection-v1',
      units: 'mm',
      sourceSHA: sha256,
      versionId,
      plate: 1,
      bedMm: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
      plateOriginMm: [0, 0],
      analysis: 'unavailable',
      instances: [
        {
          key: {
            root: { buildIndex: 0, objectId: '1', occurrence: 0 },
            rootPartKey: '3d/model.model',
            component: { kind: 'direct' },
          },
          geometry: { partKey: '3d/model.model', objectId: '1' },
          platePositionsMm: [0, 0, 0, 3, 0, 0, 0, 3, 0],
          indices: [0, 1, 2],
        },
      ],
    },
  }
}

function v2(analysis: MeshDisplayV2DTO['analysis'] = 'unavailable'): {
  ok: true
  mesh: MeshDisplayV2DTO
} {
  return {
    ok: true,
    mesh: { ...fixture().mesh, profile: 'library-mesh-selection-v2', analysis },
  }
}
const request = (body: unknown) =>
  new Request('https://farm.test/mesh-preview', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
function input(): MeshPreviewInput {
  const version = {
    id: versionId,
    sha256,
    sizeBytes: 100,
    kind: '3mf' as const,
    storageLocation: 'server' as const,
    deletedAt: null,
    purgedAt: null,
  }
  return {
    signal: new AbortController().signal,
    blobs: { read: vi.fn() },
    version,
    body: { sha256, plate: 1 },
    currentVersion: vi.fn(async () => version),
  }
}
beforeEach(() => {
  vi.restoreAllMocks()
  hooks.open.mockReset().mockResolvedValue({ ok: true, source: {} })
  hooks.dispose.mockReset().mockResolvedValue(undefined)
  hooks.read.mockReset().mockResolvedValue({ ok: true, mesh: mesh() })
  hooks.facts.mockReset().mockReturnValue({ sha256, versionId })
  hooks.workers = 0
  hooks.failTermination = false
})
afterEach(() => vi.restoreAllMocks())

describe('explicit mesh descriptor compatibility', () => {
  it('preserves the default v1 bytes and never observes executor readiness', async () => {
    const observer = vi.spyOn(selectedFaceExecutor(), 'availability')
    const result = await meshPreview(input())
    expect(result.json).toBe(JSON.stringify(fixture()))
    expect(parseMeshDisplayResponse(JSON.parse(result.json))).toEqual(fixture())
    expect(observer).not.toHaveBeenCalled()
    expect(hooks.workers).toBe(0)
  })
  it.each(['unavailable', 'requestable'] as const)(
    'requires explicit v2 for %s',
    (analysis) => {
      const value = v2(analysis)
      expect(() => parseMeshDisplayResponse(value)).toThrow()
      expect(() =>
        parseMeshDisplayResponse(value, 'library-mesh-selection-v1'),
      ).toThrow()
      expect(
        parseMeshDisplayResponse(value, 'library-mesh-selection-v2'),
      ).toEqual(value)
      expect(() =>
        parseMeshDisplayResponse(fixture(), 'library-mesh-selection-v2'),
      ).toThrow()
      expect(fixture().mesh.analysis).toBe('unavailable')
    },
  )
  it.each([
    { analysis: { state: 'requestable' } },
    { analysis: 'available' },
    { analysis: null },
    { extra: true },
    { profile: 'library-mesh-selection-v3' },
    { units: 'cm' },
    { instances: [] },
  ])('rejects malformed descriptors and geometry: %j', (patch) => {
    const value = v2()
    Object.assign(value.mesh, patch)
    expect(() =>
      parseMeshDisplayResponse(value, 'library-mesh-selection-v2'),
    ).toThrow()
  })
  it('never permits requestable in v1, even with explicit v1 parsing', () => {
    const value = fixture()
    Object.assign(value.mesh, { analysis: 'requestable' })
    expect(() => parseMeshDisplayResponse(value)).toThrow()
    expect(() =>
      parseMeshDisplayResponse(value, 'library-mesh-selection-v1'),
    ).toThrow()
    expect(() =>
      Reflect.apply(parseMeshDisplayResponse, undefined, [v2(), 'unknown']),
    ).toThrow()
  })
  it('shares strict geometry, refusal and byte bounds', () => {
    const value = v2()
    Object.assign(value.mesh.instances[0]!, { indices: [0, 1, 3] })
    expect(() =>
      parseMeshDisplayResponse(value, 'library-mesh-selection-v2'),
    ).toThrow()
    const refusal = {
      ok: false,
      code: 'source-changed',
      reason: 'O arquivo mudou.',
    }
    expect(
      parseMeshDisplayResponse(refusal, 'library-mesh-selection-v2'),
    ).toEqual(refusal)
    expect(() =>
      parseMeshDisplayResponse(
        { ...refusal, extra: true },
        'library-mesh-selection-v2',
      ),
    ).toThrow()
    const padded = { ...v2().mesh, sourceSHA: 'x'.repeat(1048576) }
    expect(serializeMeshDisplay(padded)).toMatchObject({
      ok: false,
      code: 'response-too-large',
    })
    expect(() =>
      parseMeshDisplayResponse(
        { ok: true, mesh: padded },
        'library-mesh-selection-v2',
      ),
    ).toThrow()
  })
  it.each(['library-mesh-selection-v1', 'unknown', null, {}, 2])(
    'rejects unknown request profile before source work: %j',
    async (parserProfile) => {
      const body = { sha256, plate: 1, parserProfile }
      await expect(readMeshPreviewBody(request(body))).rejects.toMatchObject({
        status: 400,
      })
      const call = input()
      Object.assign(call.body, { parserProfile })
      await expect(meshPreview(call)).rejects.toThrow()
      expect(hooks.open).not.toHaveBeenCalled()
      expect(hooks.read).not.toHaveBeenCalled()
      expect(call.currentVersion).not.toHaveBeenCalled()
    },
  )
  it('accepts omission or only the explicit v2 request profile', async () => {
    const legacy = { sha256, plate: 1 }
    const optedIn = { ...legacy, parserProfile: 'library-mesh-selection-v2' }
    expect(await readMeshPreviewBody(request(legacy))).toEqual(legacy)
    expect(await readMeshPreviewBody(request(optedIn))).toEqual(optedIn)
    expect(hooks.open).not.toHaveBeenCalled()
    expect(hooks.workers).toBe(0)
  })
  it('keeps strict request keys and the 1 KiB streamed bound', async () => {
    await expect(
      readMeshPreviewBody(request({ sha256, plate: 1, extra: true })),
    ).rejects.toMatchObject({ status: 400 })
    await expect(
      readMeshPreviewBody(
        request({ sha256, plate: 1, parserProfile: 'x'.repeat(1024) }),
      ),
    ).rejects.toMatchObject({ status: 413 })
  })
  it.each(['unavailable', 'requestable'] as const)(
    'returns v2 with observed %s and unchanged geometry/read limits',
    async (analysis) => {
      const observer = vi
        .spyOn(selectedFaceExecutor(), 'availability')
        .mockReturnValue(analysis)
      const call = input()
      call.body.parserProfile = 'library-mesh-selection-v2'
      const result = await meshPreview(call)
      expect(result.response).toEqual(v2(analysis))
      expect(
        parseMeshDisplayResponse(
          JSON.parse(result.json),
          'library-mesh-selection-v2',
        ),
      ).toEqual(v2(analysis))
      expect(observer).toHaveBeenCalledTimes(1)
      expect(hooks.read).toHaveBeenCalledWith(
        expect.anything(),
        { plate: 1 },
        {
          limits: {
            maxParsedVertices: 6144,
            maxTriangles: 2048,
            maxExpandedVertices: 6144,
            maxExpandedTriangles: 2048,
            maxOccurrences: 32,
            maxComponents: 32,
            maxOutputBytes: 1048576,
          },
          signal: call.signal,
        },
      )
      expect(hooks.dispose).toHaveBeenCalledTimes(1)
      expect(call.currentVersion).toHaveBeenCalledTimes(1)
      expect(hooks.workers).toBe(0)
    },
  )
  it('preserves source refusals, bound identity, disposal and cancellation guards', async () => {
    const observer = vi.spyOn(selectedFaceExecutor(), 'availability')
    const call = input()
    call.body.parserProfile = 'library-mesh-selection-v2'
    hooks.read.mockResolvedValueOnce({ ok: false, code: 'limit-exceeded' })
    expect((await meshPreview(call)).response).toMatchObject({
      ok: false,
      code: 'limit-exceeded',
    })
    hooks.read.mockResolvedValueOnce({
      ok: true,
      mesh: { ...mesh(), versionId: '22222222-2222-4222-8222-222222222222' },
    })
    expect((await meshPreview(call)).response).toMatchObject({
      ok: false,
      code: 'source-changed',
    })
    expect(observer).not.toHaveBeenCalled()
    hooks.dispose.mockRejectedValueOnce(new Error('synthetic disposal failure'))
    await expect(meshPreview(call)).rejects.toMatchObject({ status: 503 })
    expect(observer).not.toHaveBeenCalled()
    expect(hooks.dispose).toHaveBeenCalledTimes(3)
    const controller = new AbortController()
    controller.abort()
    expect(
      (await meshPreview({ ...call, signal: controller.signal })).response,
    ).toMatchObject({ ok: false, code: 'cancelled' })
    expect(hooks.workers).toBe(0)
  })
  it('refuses changed source before observing readiness', async () => {
    const observer = vi.spyOn(selectedFaceExecutor(), 'availability')
    const call = input()
    call.body.parserProfile = 'library-mesh-selection-v2'
    vi.mocked(call.currentVersion).mockResolvedValue({
      ...call.version,
      sha256: 'b'.repeat(64),
    })
    expect((await meshPreview(call)).response).toMatchObject({
      ok: false,
      code: 'source-changed',
    })
    expect(observer).not.toHaveBeenCalled()
    expect(hooks.dispose).toHaveBeenCalledTimes(1)
  })
})

describe('read-only executor availability', () => {
  it('unknown process state is unavailable without initializing it', async () => {
    vi.resetModules()
    const fresh =
      await import('../../apps/farm/server/utils/library/selected-face-executor.ts')
    expect(fresh.selectedFaceAnalysisAvailability()).toBe('unavailable')
    expect(hooks.workers).toBe(0)
  })
  it('missing packaged assets and dev layout remain unavailable', async () => {
    expect(
      resolvePackagedSelectedFaceWorker('apps/farm/server/index.ts'),
    ).toBeNull()
    expect(
      resolvePackagedSelectedFaceWorker('/nonexistent/server/index.mjs'),
    ).toBeNull()
    const executor = createSelectedFaceExecutor({ workerURL: null })
    expect(executor.availability()).toBe('unavailable')
    await executor.close()
    expect(executor.availability()).toBe('unavailable')
    expect(hooks.workers).toBe(0)
  })
  it.each([false, true])(
    'observes busy and broken=%s without probing or reserving',
    async (broken) => {
      hooks.failTermination = broken
      const executor = createSelectedFaceExecutor({
        workerURL: new URL('file:///synthetic/selected-face.worker.mjs'),
      })
      const model = mesh()
      const source = (await hooks.open()).source
      const job = {
        mesh: model,
        selection: {
          sourceSHA: sha256,
          versionId,
          plate: 1,
          instanceKey: model.instances[0]!.key,
          triangleIndex: 0,
        },
        contextGeneration: 0,
        isCurrent: vi.fn(() => true),
        source,
      }
      expect(executor.availability()).toBe('requestable')
      expect(executor.availability()).toBe('requestable')
      expect(job.isCurrent).not.toHaveBeenCalled()
      expect(hooks.workers).toBe(0)
      const pending = executor.run(job)
      expect(executor.availability()).toBe('unavailable')
      expect(await pending).toMatchObject({
        kind: 'refused',
        code: 'analysis-unavailable',
      })
      expect(hooks.workers).toBe(1)
      expect(executor.availability()).toBe(
        broken ? 'unavailable' : 'requestable',
      )
      expect(executor.availability()).toBe(
        broken ? 'unavailable' : 'requestable',
      )
      expect(hooks.workers).toBe(1)
      await executor.close()
      expect(executor.availability()).toBe('unavailable')
    },
  )
  it('facade observes the same executor, including closed state', async () => {
    await selectedFaceExecutor().close()
    expect(selectedFaceAnalysisAvailability()).toBe('unavailable')
    expect(hooks.workers).toBe(0)
  })
})
