// SPDX-License-Identifier: AGPL-3.0-or-later
import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { basename, dirname, sep } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import type {
  LibraryMeshGeometry,
  LibraryMeshInstance,
} from '../../../../../packages/shared/src/print-file/3mf-mesh-read-model.ts'
import type { BoundLibraryMesh } from './organizer-mesh.ts'
import {
  OrganizerSourceError,
  rehashVerifiedSource,
  verifiedSourceFacts,
  type VerifiedSource,
} from './organizer-source.ts'
import {
  EdgeIncidenceBudget,
  LogicalLedger,
  SELECTED_FACE_LIMITS,
  SELECTED_FACE_PROTOCOL,
  SelectedFaceRefusal,
  bindingBytes,
  checkShape,
  checkWorkerReply,
  checkedTriangle,
  copySelection,
  countTriangleEdges,
  hasOverlongIdentity,
  isSelection,
  numbersBytes,
  replyReserveBytes,
  sameInstanceKey,
  selectedFaceRefusal,
  type SelectedFaceAnalysis,
  type SelectedFaceBinding,
  type SelectedFaceExecute,
  type SelectedFaceLimits,
  type SelectedFaceRefusalCode,
  type SelectedFaceSelection,
  type SelectedFaceWorkerReply,
} from './selected-face-protocol.ts'

/**
 * Bounded selected-face executor (server only).
 *
 * One process-owned executor admits a single job at a time, with no queue.
 * Each job binds the selection to a server-produced BoundLibraryMesh and the
 * live VerifiedSource it was read from, preflights shape, numbers, triangle,
 * edge-incidence and logical-byte budgets before each charged allocation,
 * then runs the shared helpers in one disposable Node Worker that receives
 * only fresh transferred plate-frame geometry. The Worker is terminated on
 * every terminal path, the source is rehashed before a result is released,
 * and the admission slot is released only after the Worker has exited.
 *
 * There is no synchronous fallback: a missing packaged worker, an
 * unsupported launch layout or a Worker failure is analysis-unavailable.
 * The caller resolves farm/library/version access before calling, owns the
 * borrowed VerifiedSource and disposes it in `finally`; this module never
 * disposes it. Nothing is saved, written or sent to a printer.
 */

export const SELECTED_FACE_WORKER_FILE = 'selected-face.worker.mjs'

export interface SelectedFaceInput {
  /** Server-produced mesh bound by readVerifiedLibraryMesh. */
  readonly mesh: BoundLibraryMesh
  readonly selection: SelectedFaceSelection
  /** Context generation issued by the owning authorized operation. */
  readonly contextGeneration: number
  /** Internal current-context predicate supplied by that operation. */
  readonly isCurrent: (generation: number) => boolean
  /** Borrowed live token the mesh was read from; never disposed here. */
  readonly source: VerifiedSource
}

export interface SelectedFaceExecutor {
  run(
    input: SelectedFaceInput,
    signal?: AbortSignal,
  ): Promise<SelectedFaceAnalysis>
  close(): Promise<void>
}

export interface SelectedFaceExecutorOptions {
  /** Trusted worker module URL; null means the boundary is unavailable. */
  readonly workerURL: URL | null
  /** Monotonic clock in milliseconds. */
  readonly now?: () => number
  /** Internal lower-only limits (tests); never derived from a request. */
  readonly limits?: Partial<SelectedFaceLimits>
}

/**
 * Packaged worker location from the trusted Node entry argument: the
 * canonical `server/index.mjs` of a built output, then
 * `./workers/selected-face.worker.mjs` beside it. Returns null for any other
 * layout (dev mode, source tree, missing or unreadable asset).
 */
export function resolvePackagedSelectedFaceWorker(entry: unknown): URL | null {
  try {
    if (typeof entry !== 'string' || entry === '') return null
    const real = realpathSync(entry)
    if (basename(real) !== 'index.mjs' || basename(dirname(real)) !== 'server')
      return null
    if (!statSync(real).isFile()) return null
    const serverDirectory = dirname(real)
    const candidate = new URL(
      `./workers/${SELECTED_FACE_WORKER_FILE}`,
      pathToFileURL(real),
    )
    const worker = realpathSync(fileURLToPath(candidate))
    if (!worker.startsWith(serverDirectory + sep)) return null
    if (!statSync(worker).isFile()) return null
    accessSync(worker, constants.R_OK)
    return pathToFileURL(worker)
  } catch {
    return null
  }
}

function resolveLimits(
  overrides: Partial<SelectedFaceLimits> | undefined,
): SelectedFaceLimits {
  const out: Record<keyof SelectedFaceLimits, number> = {
    ...SELECTED_FACE_LIMITS,
  }
  for (const name of Object.keys(
    SELECTED_FACE_LIMITS,
  ) as (keyof SelectedFaceLimits)[]) {
    const value = overrides?.[name]
    if (value === undefined) continue
    if (
      !Number.isSafeInteger(value) ||
      value < 0 ||
      value > SELECTED_FACE_LIMITS[name]
    )
      throw new RangeError(`selected-face limit ${name} may only be lowered`)
    out[name] = value
  }
  return Object.freeze(out)
}

/** Yield cadence for scans and fills. */
const YIELD_EVERY = 256

type Outcome =
  | { readonly kind: 'refused'; readonly code: SelectedFaceRefusalCode }
  | { readonly kind: 'candidate'; readonly reply: SelectedFaceWorkerReply }

const refusedOutcome = (code: SelectedFaceRefusalCode): Outcome => ({
  kind: 'refused',
  code,
})

class TerminationFailed extends Error {}

interface Job {
  readonly abort: () => void
  done: Promise<unknown>
}

interface Prepared {
  readonly binding: SelectedFaceBinding
  message: SelectedFaceExecute | null
}

function sourceCode(error: unknown): SelectedFaceRefusalCode {
  return error instanceof OrganizerSourceError &&
    error.code === 'source-changed'
    ? 'source-changed'
    : 'analysis-unavailable'
}

/** Registered facts must still name the mesh's digest and version. */
function sourceMatches(
  source: VerifiedSource,
  mesh: BoundLibraryMesh,
): SelectedFaceRefusalCode | null {
  try {
    const facts = verifiedSourceFacts(source)
    return facts.sha256 === mesh.sourceSHA && facts.versionId === mesh.versionId
      ? null
      : 'source-changed'
  } catch (error) {
    return sourceCode(error)
  }
}

function findInstance(
  mesh: BoundLibraryMesh,
  selection: SelectedFaceSelection,
): { instance: LibraryMeshInstance; geometry: LibraryMeshGeometry } | null {
  let found: LibraryMeshInstance | null = null
  for (const instance of mesh.instances) {
    if (!sameInstanceKey(instance.key, selection.instanceKey)) continue
    if (found !== null) return null
    found = instance
  }
  if (found === null) return null
  const geometry = mesh.geometries[found.geometryIndex]
  if (geometry === undefined) return null
  return { instance: found, geometry }
}

export function createSelectedFaceExecutor(
  options: SelectedFaceExecutorOptions,
): SelectedFaceExecutor {
  const limits = resolveLimits(options.limits)
  const now = options.now ?? (() => performance.now())
  const workerURL = options.workerURL
  let closed = false
  /** Set when termination could not be confirmed; the slot stays occupied. */
  let broken = false
  let active: Job | null = null
  let lastJob = 0

  async function prepare(
    input: SelectedFaceInput,
    jobId: string,
    check: () => SelectedFaceRefusalCode | null,
  ): Promise<Prepared | SelectedFaceRefusalCode> {
    const { mesh, selection, contextGeneration } = input
    if (
      typeof mesh !== 'object' ||
      mesh === null ||
      mesh.binding !== 'verified-source' ||
      typeof input.isCurrent !== 'function' ||
      !Number.isSafeInteger(contextGeneration) ||
      contextGeneration < 0
    )
      return 'analysis-unavailable'
    const mismatch = sourceMatches(input.source, mesh)
    if (mismatch !== null) return mismatch
    if (!isSelection(selection))
      return hasOverlongIdentity(selection)
        ? 'limit-exceeded'
        : 'stale-selection'
    if (
      selection.sourceSHA !== mesh.sourceSHA ||
      selection.versionId !== mesh.versionId ||
      selection.plate !== mesh.plate
    )
      return 'stale-selection'
    const early = check()
    if (early !== null) return early
    const located = findInstance(mesh, selection)
    if (located === null) return 'stale-selection'
    const positions = located.instance.platePositionsMm
    const indices = located.geometry.indices
    if (
      !Array.isArray(positions) ||
      !Array.isArray(indices) ||
      positions.length !== located.geometry.positionsMm.length
    )
      return 'degenerate-geometry'

    // Lengths only: no copy before the shape and triangle ceilings hold.
    const triangles = checkShape(
      positions.length,
      indices.length,
      limits.maxTriangles,
    )
    if (selection.triangleIndex >= triangles) return 'stale-selection'

    const binding: SelectedFaceBinding = Object.freeze({
      protocol: SELECTED_FACE_PROTOCOL,
      jobId,
      contextGeneration,
      selection: copySelection(selection),
    })
    const ledger = new LogicalLedger(limits.maxLogicalBytes)
    const pos = numbersBytes(positions.length)
    const idx = numbersBytes(indices.length)
    ledger.charge(pos) // retained source positions
    ledger.charge(idx) // retained source indices
    ledger.charge(pos) // fresh transferable positions
    ledger.charge(idx) // fresh transferable indices
    ledger.charge(pos) // worker ordinary-array copy
    ledger.charge(idx) // worker ordinary-array copy
    ledger.charge(bindingBytes(binding)) // parent envelope
    ledger.charge(bindingBytes(binding)) // worker-received envelope
    ledger.charge(replyReserveBytes(binding)) // worker reply
    ledger.charge(replyReserveBytes(binding)) // parent-received reply

    // Every vertex, including unused ones, is finite.
    for (let i = 0; i < positions.length; i++) {
      if (i % (3 * YIELD_EVERY) === 0 && i > 0) {
        await yieldTurn()
        const stop = check()
        if (stop !== null) return stop
      }
      if (
        !Number.isFinite(positions[i]) ||
        !Number.isFinite(positions[i]! * 10_000)
      )
        return 'non-finite-number'
    }

    // Every triangle: finite non-degenerate corners and edge incidence.
    const budget = new EdgeIncidenceBudget(limits.maxEdgeIncidenceCost, ledger)
    for (let k = 0; k < triangles; k++) {
      if (k % YIELD_EVERY === 0 && k > 0) {
        await yieldTurn()
        const stop = check()
        if (stop !== null) {
          budget.release()
          return stop
        }
      }
      countTriangleEdges(budget, checkedTriangle(positions, indices, k))
    }
    budget.release()
    const ready = check()
    if (ready !== null) return ready

    // Fresh exact-length transferable copies, allocated once.
    const outPositions = new Float64Array(positions.length)
    const outIndices = new Uint32Array(indices.length)
    for (let i = 0; i < positions.length; i++) {
      if (i % (3 * YIELD_EVERY) === 0 && i > 0) {
        await yieldTurn()
        const stop = check()
        if (stop !== null) return stop
      }
      outPositions[i] = positions[i]!
    }
    for (let i = 0; i < indices.length; i++) {
      if (i % (3 * YIELD_EVERY) === 0 && i > 0) {
        await yieldTurn()
        const stop = check()
        if (stop !== null) return stop
      }
      outIndices[i] = indices[i]!
    }
    return {
      binding,
      message: {
        ...binding,
        kind: 'execute',
        positions: outPositions,
        indices: outIndices,
      },
    }
  }

  /** Runs the Worker; resolves after it has exited (or throws TerminationFailed). */
  async function launch(
    url: URL,
    prepared: Prepared,
    deadline: number,
    job: AbortSignal,
    isCurrent: () => boolean,
  ): Promise<Outcome> {
    let worker: Worker | null = null
    let exited: Promise<unknown> = Promise.resolve()
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    try {
      return await new Promise<Outcome>((settleOutcome) => {
        let settled = false
        const settle = (outcome: Outcome): void => {
          if (settled) return
          settled = true
          settleOutcome(outcome)
        }
        const remaining = deadline - now()
        if (remaining <= 0) return settle(refusedOutcome('limit-exceeded'))
        timer = setTimeout(
          () => settle(refusedOutcome('limit-exceeded')),
          Math.ceil(remaining),
        )
        onAbort = () => settle(refusedOutcome('cancelled'))
        job.addEventListener('abort', onAbort, { once: true })
        if (job.aborted) return settle(refusedOutcome('cancelled'))
        try {
          worker = new Worker(url, {
            argv: [],
            env: {},
            execArgv: [],
            resourceLimits: {
              maxOldGenerationSizeMb: 64,
              maxYoungGenerationSizeMb: 16,
            },
          })
        } catch {
          return settle(refusedOutcome('analysis-unavailable'))
        }
        const started = worker
        exited = new Promise((resolveExit) => started.once('exit', resolveExit))
        started.on('message', (value: unknown) => {
          if (job.aborted) return settle(refusedOutcome('cancelled'))
          if (now() >= deadline) return settle(refusedOutcome('limit-exceeded'))
          const reply = checkWorkerReply(value, prepared.binding)
          if (reply === null)
            return settle(refusedOutcome('analysis-unavailable'))
          if (!isCurrent()) return settle(refusedOutcome('stale-selection'))
          if (reply.kind === 'refused')
            return settle(refusedOutcome(reply.code))
          settle({ kind: 'candidate', reply })
        })
        started.on('messageerror', () =>
          settle(refusedOutcome('analysis-unavailable')),
        )
        started.on('error', () =>
          settle(refusedOutcome('analysis-unavailable')),
        )
        started.on('exit', () => settle(refusedOutcome('analysis-unavailable')))
        if (now() >= deadline) return settle(refusedOutcome('limit-exceeded'))
        const message = prepared.message
        prepared.message = null
        if (message === null)
          return settle(refusedOutcome('analysis-unavailable'))
        try {
          started.postMessage(message, [
            message.positions.buffer as ArrayBuffer,
            message.indices.buffer as ArrayBuffer,
          ])
        } catch {
          settle(refusedOutcome('analysis-unavailable'))
        }
      })
    } finally {
      clearTimeout(timer)
      if (onAbort) job.removeEventListener('abort', onAbort)
      prepared.message = null
      const started = worker as Worker | null
      if (started !== null) {
        try {
          await started.terminate()
          await exited
        } catch {
          throw new TerminationFailed()
        } finally {
          started.removeAllListeners()
        }
      }
    }
  }

  async function execute(
    input: SelectedFaceInput,
    signal: AbortSignal | undefined,
    job: AbortController,
  ): Promise<SelectedFaceAnalysis> {
    const deadline = now() + limits.deadlineMs
    const isCurrent = (): boolean => {
      try {
        return input.isCurrent(input.contextGeneration) === true
      } catch {
        return false
      }
    }
    const check = (): SelectedFaceRefusalCode | null => {
      if (job.signal.aborted) return 'cancelled'
      if (now() >= deadline) return 'limit-exceeded'
      if (!isCurrent()) return 'stale-selection'
      return null
    }
    if (signal?.aborted || job.signal.aborted)
      return selectedFaceRefusal('cancelled')
    const onAbort = (): void => job.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      if (workerURL === null) return selectedFaceRefusal('analysis-unavailable')
      if (lastJob >= Number.MAX_SAFE_INTEGER)
        return selectedFaceRefusal('analysis-unavailable')
      lastJob += 1
      let prepared: Prepared | SelectedFaceRefusalCode
      try {
        prepared = await prepare(input, String(lastJob), check)
      } catch (error) {
        if (error instanceof SelectedFaceRefusal)
          return selectedFaceRefusal(error.code)
        return selectedFaceRefusal('analysis-unavailable')
      }
      if (typeof prepared === 'string') return selectedFaceRefusal(prepared)

      const outcome = await launch(
        workerURL,
        prepared,
        deadline,
        job.signal,
        isCurrent,
      )
      if (outcome.kind === 'refused') return selectedFaceRefusal(outcome.code)

      // Candidate success: context, deadline, source facts and full rehash.
      const before = check()
      if (before !== null) return selectedFaceRefusal(before)
      const changed = sourceMatches(input.source, input.mesh)
      if (changed !== null) return selectedFaceRefusal(changed)
      const rehash = await rehashVerifiedSource(input.source, job.signal)
      if (!rehash.ok)
        return selectedFaceRefusal(
          rehash.code === 'source-changed'
            ? 'source-changed'
            : rehash.code === 'cancelled' && job.signal.aborted
              ? 'cancelled'
              : 'analysis-unavailable',
        )
      const after = check()
      if (after !== null) return selectedFaceRefusal(after)
      const reply = outcome.reply
      if (reply.kind !== 'ok')
        return selectedFaceRefusal('analysis-unavailable')
      return Object.freeze({
        kind: 'ok',
        binding: prepared.binding,
        normal: Object.freeze([
          reply.normal[0],
          reply.normal[1],
          reply.normal[2],
        ] as const),
        tilt: reply.tilt,
        centre:
          reply.centre === null
            ? null
            : Object.freeze([
                reply.centre[0],
                reply.centre[1],
                reply.centre[2],
              ] as const),
      })
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }

  return {
    async run(input, signal) {
      if (closed || broken || active !== null)
        return selectedFaceRefusal('analysis-unavailable')
      const job = new AbortController()
      const slot: Job = { abort: () => job.abort(), done: Promise.resolve() }
      active = slot
      const work = execute(input, signal, job)
      slot.done = work.catch(() => undefined)
      try {
        return await work
      } catch (error) {
        if (error instanceof TerminationFailed) broken = true
        return selectedFaceRefusal('analysis-unavailable')
      } finally {
        // Released only after the Worker exited; kept if that is unknown.
        if (!broken) active = null
      }
    },
    async close() {
      closed = true
      const current = active
      if (current === null) return
      current.abort()
      await current.done
    },
  }
}

let processExecutor: SelectedFaceExecutor | null = null

/** The single executor for this Node process (packaged worker only). */
export function selectedFaceExecutor(): SelectedFaceExecutor {
  processExecutor ??= createSelectedFaceExecutor({
    workerURL: resolvePackagedSelectedFaceWorker(process.argv[1]),
  })
  return processExecutor
}

/**
 * Facade for an already authorized library operation. It owns no second
 * queue: a concurrent call returns analysis-unavailable immediately.
 */
export function analyzeSelectedFace(
  input: SelectedFaceInput,
  signal?: AbortSignal,
): Promise<SelectedFaceAnalysis> {
  return selectedFaceExecutor().run(input, signal)
}
