import { boundPrinterString } from '@open3dfarmmanager/farm-protocol'
import {
  kobraLinkUploadBody,
  parseKobraLinkFiles,
  parseKobraLinkLibrary,
} from './files.ts'
import {
  KOBRALINK_BRIDGE_CONTROLS,
  KOBRALINK_BRIDGE_PATHS,
  KobraLinkBridgeCommand,
} from './bridge-control.ts'
import {
  KOBRALINK_CONTROLS,
  KobraLinkExtendedCommand,
  kobraLinkRequests,
} from './extended-control.ts'
import { z } from 'zod'
import { parseBoundedJson } from '../../../farm-protocol/src/json.ts'

export type KobraLinkErrorCode =
  | 'unavailable'
  | 'unauthorized'
  | 'invalid'
  | 'identity_changed'
  | 'timeout'
  | 'unsupported_state'
export class KobraLinkError extends Error {
  readonly code: KobraLinkErrorCode
  constructor(code: KobraLinkErrorCode) {
    super(`KobraLink: ${code}`)
    this.code = code
  }
}
const fail = (code: KobraLinkErrorCode): never => {
  throw new KobraLinkError(code)
}
const UPLOAD_DEADLINE_CAP_MS = 60_000
const UPLOAD_BYTES_PER_STEP = 8192
const UPLOAD_MS_PER_STEP = 1000

function kobraLinkUploadDeadlineMs(sizeBytes: number, baseMs: number): number {
  const transferMs =
    Math.ceil(sizeBytes / UPLOAD_BYTES_PER_STEP) * UPLOAD_MS_PER_STEP
  return Math.min(UPLOAD_DEADLINE_CAP_MS, baseMs + transferMs)
}
const text = z.string().min(1).max(128)
const bindingSchema = z.strictObject({
  id: text.regex(/^[A-Za-z0-9_-]+$/),
  deviceId: text,
})
export type PrinterBinding = z.infer<typeof bindingSchema>
const liveSchema = z.object({
  connected: z.boolean().optional(),
  progress: z.number().finite().min(0).max(1).optional(),
  updatedAt: z.number().finite().optional(),
  firmwareVersion: text.optional(),
  printState: text.optional(),
  kobraState: text.optional(),
  filename: z.string().optional(),
  printDurationSec: z.number().finite().nonnegative().optional(),
  connectionError: z.object({ code: text }).nullable().optional(),
})
const printerSchema = z.object({
  id: text.regex(/^[A-Za-z0-9_-]+$/),
  deviceId: text,
  name: z.string().max(128),
  live: liveSchema.nullable().optional(),
})
const identityWireSchema = printerSchema.extend({
  ip: z.string().max(64).optional(),
  model: z.string().max(128).nullable().optional(),
})
export interface PrinterStatus extends PrinterBinding {
  name: string
  availability: 'available' | 'unavailable' | 'disconnected'
  printState:
    | 'printing'
    | 'paused'
    | 'pausing'
    | 'complete'
    | 'standby'
    | 'error'
    | 'unknown'
  firmware: string | null
  model: 'Kobra X'
  modelEvidence: 'user_declared_unverified'
}
/**
 * Sanitized onboarding identity. No MQTT user, password, URL, settings or
 * camera fields. `ip` is the address the bridge stores; `model` is the raw
 * bridge label (evidence only, never a support claim).
 */
export interface PrinterIdentity extends PrinterBinding {
  ip: string | null
  model: string | null
  firmware: string | null
}
export interface PrinterObservation extends PrinterStatus {
  connectionReason?:
    'lost' | 'unreachable' | 'unreachable_ip' | 'client_certificate_missing'
  progress: number | null
  observedAt: number | null
  lastJob?: {
    outcome: 'completed' | 'cancelled' | 'failed'
    filename?: string
    printDuration?: number
    endedAt: number
  }
}
export type KobraLinkControlAction = 'pause' | 'resume' | 'cancel'
export interface KobraLinkControlResult {
  accepted: true
  confirmed: false
}
export type KobraLinkFetch = (
  url: string,
  init: RequestInit,
) => Promise<Response>
export type KobraLinkOwnedFetch = KobraLinkFetch & { close?(): Promise<void> }
export interface KobraLinkOptions {
  origin: string
  allowedOrigins: readonly string[]
  timeoutMs?: number
  staleAfterMs?: number
  signal?: AbortSignal
  fetch?: KobraLinkOwnedFetch
  beforeRequest?(path: string, method: 'GET' | 'POST' | 'DELETE'): void
}
type GuardedControl =
  | { kind: 'lifecycle'; action: KobraLinkControlAction }
  | { kind: 'extended'; command: KobraLinkExtendedCommand }
  | { kind: 'library'; fileId: string }
function originOnly(value: string): string {
  try {
    const url = new URL(value)
    const parts = url.hostname.split('.').map(Number)
    const [a, b] = parts
    const privateHost =
      url.hostname === '[::1]' ||
      (parts.length === 4 &&
        parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) &&
        (a === 127 ||
          a === 10 ||
          (a === 172 && b !== undefined && b >= 16 && b <= 31) ||
          (a === 192 && b === 168)))
    if (
      !privateHost ||
      !['http:', 'https:'].includes(url.protocol) ||
      value !== url.origin ||
      url.username ||
      url.password
    )
      return fail('invalid')
    return url.origin
  } catch {
    return fail('invalid')
  }
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  return result.success ? result.data : fail('invalid')
}

/** Connector-local custody only. Authentication routes/cookies remain unverified against a live bridge. */
export function createKobraLinkClient(options: KobraLinkOptions) {
  const origin = originOnly(options.origin)
  if (!options.allowedOrigins.map(originOnly).includes(origin)) fail('invalid')
  const timeoutMs = parse(
    z.number().int().min(1).max(60_000),
    options.timeoutMs ?? 5000,
  )
  const staleAfterMs = parse(
    z.number().int().min(1).max(300_000),
    options.staleAfterMs ?? 15_000,
  )
  const transport = options.fetch ?? fetch
  const closeTransport = options.fetch?.close?.bind(options.fetch)
  let cookie = ''
  let generation = 0
  let creating = false
  const identities = new Map<string, string>()
  const pending = new Set<Promise<void>>()
  let cleanupFailure: { error: unknown } | undefined
  function retain(work: Promise<unknown>) {
    const settled = work.then(
      () => {
        pending.delete(settled)
      },
      () => {
        pending.delete(settled)
      },
    )
    pending.add(settled)
  }
  function retainCleanup(start: () => Promise<void>, signal: AbortSignal) {
    // Snapshot before cancellation: a later abort must not mask an unrelated failure.
    // Only this request's exact abort reason is expected; drain still joins the work.
    const ownedAbort = signal.aborted ? { reason: signal.reason } : undefined
    const work = Promise.withResolvers<void>()
    retain(
      work.promise.catch((error: unknown) => {
        if (!ownedAbort || error !== ownedAbort.reason)
          cleanupFailure ??= { error }
      }),
    )
    try {
      work.resolve(start())
    } catch (error) {
      work.reject(error)
    }
  }
  async function drainRequests() {
    while (pending.size) await Promise.all(pending)
    if (cleanupFailure) throw cleanupFailure.error
  }
  function prepareRequest(
    path: string,
    method: 'GET' | 'POST' | 'DELETE',
    body?: unknown,
    auth = false,
    expectedGeneration = generation,
    deadlineMs = timeoutMs,
    signal = options.signal,
  ) {
    if (expectedGeneration !== generation) fail('unauthorized')
    if (signal?.aborted) fail('unavailable')
    if (!auth && path !== '/api/v1/setup/status' && !cookie)
      fail('unauthorized')
    const controller = new AbortController()
    const url = origin + path
    const init: RequestInit = Object.freeze({
      method,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
      headers: Object.freeze({
        accept: 'application/json',
        Origin: origin,
        ...(body === undefined || body instanceof FormData
          ? {}
          : { 'content-type': 'application/json' }),
        ...(cookie ? { Cookie: cookie } : {}),
      }),
      ...(body === undefined
        ? {}
        : { body: body instanceof FormData ? body : JSON.stringify(body) }),
    })
    const responseReady = Promise.withResolvers<Response>()
    let started = false
    function send(): undefined {
      started = true
      try {
        responseReady.resolve(transport(url, init))
      } catch (error) {
        responseReady.reject(error)
      }
      return undefined
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let cancel: () => void = () => {}
    const deadline = new Promise<never>((_, reject) => {
      const abort = (code: 'unavailable' | 'timeout') => {
        const error = new KobraLinkError(code)
        if (!started) responseReady.reject(error)
        controller.abort()
        reject(error)
      }
      cancel = () => abort('unavailable')
      signal?.addEventListener('abort', cancel, { once: true })
      timer = setTimeout(() => abort('timeout'), deadlineMs)
    })
    async function readResponse(response: Response) {
      if (controller.signal.aborted) fail('timeout')
      if (expectedGeneration !== generation) fail('unauthorized')
      if (
        response.redirected ||
        (response.status >= 300 && response.status < 400)
      )
        fail('invalid')
      if (response.status === 401 || response.status === 403) {
        cookie = ''
        generation++
        fail('unauthorized')
      }
      if (!response.ok)
        fail(response.status === 400 ? 'invalid' : 'unavailable')
      if (auth) {
        const cookies = response.headers.getSetCookie()
        const secure = origin.startsWith('https:')
        const name = `${secure ? '__Secure-' : ''}better-auth.session_token`
        const tokens = cookies.filter((value) =>
          /^(?:__Secure-|__Host-)?better-auth\.session_token=/.test(value),
        )
        if (cookies.join('; ').length > 8192 || tokens.length !== 1)
          fail('invalid')
        const token = tokens[0] ?? ''
        const [pair = '', ...attributes] = token.split(';')
        const attrs = attributes.map((value) => value.trim().toLowerCase())
        if (
          !pair.startsWith(`${name}=`) ||
          !/^[A-Za-z0-9_.-]+=[\x21-\x2B\x2D-\x3A\x3C-\x7E]+$/.test(pair) ||
          attrs.some((value) => value.startsWith('domain=')) ||
          attrs.some(
            (value) => value.startsWith('path=') && value !== 'path=/',
          ) ||
          attrs.includes('secure') !== secure ||
          (response.url && new URL(response.url).origin !== origin)
        )
          fail('invalid')
        cookie = pair
        return { contract: 'unverified' }
      }
      if (response.status === 204) return null
      if (
        response.headers.get('content-type')?.split(';')[0]?.trim() !==
          'application/json' ||
        !response.body
      )
        fail('invalid')
      const length = response.headers.get('content-length')
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > 65536))
        fail('invalid')
      const stream = response.body
      if (!stream) return fail('invalid')
      const reader = stream.getReader()
      let cancelling = false
      const cancel = () => {
        if (!cancelling) {
          cancelling = true
          retainCleanup(() => reader.cancel(), controller.signal)
        }
      }
      controller.signal.addEventListener('abort', cancel, { once: true })
      const chunks: Uint8Array[] = []
      let bytes = 0
      try {
        while (true) {
          const chunk = await reader.read()
          if (controller.signal.aborted) fail('timeout')
          if (chunk.done) break
          bytes += chunk.value.byteLength
          if (bytes > 65536) fail('invalid')
          chunks.push(chunk.value)
        }
      } finally {
        controller.signal.removeEventListener('abort', cancel)
        cancel()
        reader.releaseLock()
      }
      try {
        return parseBoundedJson(
          new TextDecoder('utf-8', { fatal: true }).decode(
            Buffer.concat(chunks),
          ),
          { maxBytes: 65536, maxDepth: 12, maxValues: 4096 },
        )
      } catch {
        return fail('invalid')
      }
    }
    const operation = responseReady.promise.then(async (response) => {
      try {
        return await readResponse(response)
      } finally {
        const body = response.body
        if (body && !response.bodyUsed)
          retainCleanup(() => body.cancel(), controller.signal)
      }
    })
    // The caller deadline can settle before fetch or a response body stops.
    // Close must join those operations even on timeout or abort.
    retain(operation)
    const result = Promise.race([operation, deadline])
      .catch((error: unknown) => {
        if (error instanceof KobraLinkError) throw error
        return fail('unavailable')
      })
      .finally(() => {
        signal?.removeEventListener('abort', cancel)
        clearTimeout(timer)
        controller.abort()
      })
    return { send, result, reject: responseReady.reject }
  }
  async function request(
    path: string,
    method: 'GET' | 'POST' | 'DELETE',
    body?: unknown,
    auth = false,
    expectedGeneration = generation,
    deadlineMs = timeoutMs,
    signal = options.signal,
  ): Promise<unknown> {
    const prepared = prepareRequest(
      path,
      method,
      body,
      auth,
      expectedGeneration,
      deadlineMs,
      signal,
    )
    try {
      options.beforeRequest?.(path, method)
      prepared.send()
    } catch (error) {
      prepared.reject(error)
    }
    return prepared.result
  }
  function observe(
    value: unknown,
    expected?: PrinterBinding,
  ): PrinterObservation {
    const p = parse(printerSchema, value)
    if (
      (expected &&
        (p.id !== expected.id || p.deviceId !== expected.deviceId)) ||
      (identities.has(p.id) && identities.get(p.id) !== p.deviceId)
    )
      fail('identity_changed')
    identities.set(p.id, p.deviceId)
    const live = p.live
    const fresh =
      live?.updatedAt !== undefined &&
      Date.now() >= live.updatedAt &&
      Date.now() - live.updatedAt <= staleAfterMs
    const availability =
      live?.connected === false
        ? 'disconnected'
        : live?.connected === true && fresh
          ? 'available'
          : 'unavailable'
    const state = live?.kobraState === 'pausing' ? 'pausing' : live?.printState
    const printState =
      availability === 'available' &&
      (state === 'printing' ||
        state === 'paused' ||
        state === 'pausing' ||
        state === 'complete' ||
        state === 'standby' ||
        state === 'error')
        ? state
        : 'unknown'
    const outcome =
      live?.kobraState === 'finished'
        ? 'completed'
        : live?.kobraState === 'canceled' || live?.kobraState === 'stoped'
          ? 'cancelled'
          : live?.kobraState === 'failed'
            ? 'failed'
            : undefined
    const filename =
      live?.filename === undefined
        ? undefined
        : boundPrinterString(
            live.filename.replace(/[\u0000-\u001f\u007f-\u009f]/g, ''),
          )
    const endedAt = live?.updatedAt
    return {
      ...(availability === 'available' &&
      outcome &&
      endedAt !== undefined &&
      Number.isSafeInteger(endedAt) &&
      endedAt >= 0
        ? {
            lastJob: {
              outcome,
              ...(filename ? { filename } : {}),
              ...(live?.printDurationSec !== undefined
                ? { printDuration: live.printDurationSec }
                : {}),
              endedAt,
            },
          }
        : {}),
      id: p.id,
      deviceId: p.deviceId,
      name: p.name,
      availability,
      ...(live?.connected === false &&
      (live.connectionError?.code === 'lost' ||
        live.connectionError?.code === 'unreachable' ||
        live.connectionError?.code === 'unreachable_ip' ||
        live.connectionError?.code === 'client_certificate_missing')
        ? { connectionReason: live.connectionError.code }
        : {}),
      printState,
      progress: live?.progress ?? null,
      observedAt: live?.updatedAt ?? null,
      firmware:
        live?.firmwareVersion && live.firmwareVersion !== 'unknown'
          ? live.firmwareVersion
          : null,
      model: 'Kobra X',
      modelEvidence: 'user_declared_unverified',
    }
  }
  function sanitize(value: unknown, expected?: PrinterBinding): PrinterStatus {
    const {
      connectionReason: _connectionReason,
      progress: _progress,
      observedAt: _observedAt,
      lastJob: _lastJob,
      ...status
    } = observe(value, expected)
    return status
  }
  async function getPrinterObservation(
    binding: PrinterBinding,
    signal?: AbortSignal,
  ): Promise<PrinterObservation> {
    const b = parse(bindingSchema, binding)
    return observe(
      await request(
        `/api/v1/printers/${encodeURIComponent(b.id)}`,
        'GET',
        undefined,
        false,
        generation,
        timeoutMs,
        signal,
      ),
      b,
    )
  }
  function identify(value: unknown): PrinterIdentity {
    const wire = parse(identityWireSchema, value)
    const status = sanitize(wire)
    const ip = z.ipv4().safeParse(wire.ip)
    return {
      id: status.id,
      deviceId: status.deviceId,
      ip: ip.success ? ip.data : null,
      model: wire.model ?? null,
      firmware: status.firmware,
    }
  }
  async function listPrinters(): Promise<PrinterStatus[]> {
    return parse(
      z.array(z.unknown()).max(256),
      await request('/api/v1/printers', 'GET'),
    ).map((p) => sanitize(p))
  }
  async function getPrinter(binding: PrinterBinding): Promise<PrinterStatus> {
    const b = parse(bindingSchema, binding)
    return sanitize(
      await request(`/api/v1/printers/${encodeURIComponent(b.id)}`, 'GET'),
      b,
    )
  }
  async function preflightPrinter(
    id: string,
    sessionGeneration: number,
    signal?: AbortSignal,
    binding?: PrinterBinding,
  ) {
    const current = sanitize(
      await request(
        `/api/v1/printers/${id}`,
        'GET',
        undefined,
        false,
        sessionGeneration,
        timeoutMs,
        signal,
      ),
      binding,
    )
    if (current.id !== id) fail('identity_changed')
    if (current.availability !== 'available') fail('unavailable')
    return current.printState
  }
  function requireExtendedState(
    state: PrinterStatus['printState'],
    requiresIdle: boolean,
  ) {
    if (
      state === 'unknown' ||
      state === 'error' ||
      (requiresIdle && state !== 'standby' && state !== 'complete')
    )
      fail('unsupported_state')
  }
  function requireLifecycleState(
    state: PrinterStatus['printState'],
    command: KobraLinkControlAction,
  ) {
    if (
      !(command === 'resume'
        ? state === 'paused'
        : command === 'pause'
          ? state === 'printing'
          : state === 'printing' || state === 'paused' || state === 'pausing')
    )
      fail('unsupported_state')
  }
  function libraryBody(fileId: string) {
    return { fileId, excludedObjects: [] }
  }
  async function prepareGuardedControl(
    binding: PrinterBinding,
    command: GuardedControl,
    signal: AbortSignal,
  ) {
    const b = parse(bindingSchema, binding)
    const sessionGeneration = generation
    const printerPath = `/api/v1/printers/${b.id}`
    const lifecycle = command.kind === 'lifecycle' ? command.action : undefined
    const acceptsJson = command.kind === 'library'
    const requiresIdle =
      command.kind === 'library' ||
      (command.kind === 'extended' &&
        (command.command.action === 'home' ||
          command.command.action === 'start_print'))
    const [wire, extra] =
      command.kind === 'lifecycle'
        ? [{ path: `print/${command.action}`, body: undefined }]
        : command.kind === 'library'
          ? [{ path: 'print', body: libraryBody(command.fileId) }]
          : kobraLinkRequests(command.command)
    if (!wire || extra) return fail('invalid')
    const state = await preflightPrinter(b.id, sessionGeneration, signal, b)
    if (lifecycle) requireLifecycleState(state, lifecycle)
    else requireExtendedState(state, requiresIdle)
    const prepared = prepareRequest(
      `${printerPath}/${wire.path}`,
      'POST',
      wire.body,
      false,
      sessionGeneration,
      timeoutMs,
      signal,
    )
    const acknowledgement = prepared.result.then(
      (response) => ({ acknowledged: acceptsJson || response === null }),
      () => ({ acknowledged: false }),
    )
    return Object.freeze({
      send: prepared.send,
      waitForAcknowledgement: () => acknowledgement,
    })
  }
  async function sendExtended(
    printerId: string,
    wires: { path: string; body: unknown }[],
    requiresIdle: boolean,
  ): Promise<KobraLinkControlResult> {
    const id = parse(bindingSchema.shape.id, printerId)
    const sessionGeneration = generation
    // Recheck identity, freshness and session before every write, including
    // each axis of a partial home. Never retry a potentially accepted write.
    for (const wire of wires) {
      requireExtendedState(
        await preflightPrinter(id, sessionGeneration),
        requiresIdle,
      )
      const response = await request(
        `/api/v1/printers/${id}/${wire.path}`,
        'POST',
        wire.body,
        false,
        sessionGeneration,
      )
      if (response !== null) fail('invalid')
    }
    return { accepted: true, confirmed: false }
  }
  return {
    authContract: 'unverified' as const,
    clearSession() {
      generation++
      cookie = ''
    },
    prepareGuardedControl,
    drainRequests,
    closeTransport,
    async setupStatus() {
      return parse(
        z.object({ needsSetup: z.boolean() }),
        await request('/api/v1/setup/status', 'GET'),
      )
    },
    async authenticate(input: {
      ownership: 'fresh_owned'
      mode: 'signup' | 'signin'
      name: string
      email: string
      password: string
    }) {
      const authGeneration = ++generation
      cookie = ''
      const data = parse(
        z.strictObject({
          ownership: z.literal('fresh_owned'),
          mode: z.enum(['signup', 'signin']),
          name: z.string().min(1).max(128),
          email: z.email().max(254),
          password: z.string().min(8).max(256),
        }),
        input,
      )
      cookie = ''
      if (
        data.mode === 'signup' &&
        !parse(
          z.object({ needsSetup: z.boolean() }),
          await request('/api/v1/setup/status', 'GET'),
        ).needsSetup
      )
        fail('unauthorized')
      return request(
        `/api/auth/${data.mode === 'signup' ? 'sign-up' : 'sign-in'}/email`,
        'POST',
        {
          email: data.email,
          password: data.password,
          ...(data.mode === 'signup' ? { name: data.name } : {}),
        },
        true,
        authGeneration,
      )
    },
    listPrinters,
    async listPrinterFiles(binding: PrinterBinding) {
      const b = parse(bindingSchema, binding)
      await getPrinter(b)
      const value = await request(
        `/api/v1/printers/${b.id}/printer-files`,
        'GET',
      )
      try {
        return parseKobraLinkFiles(value)
      } catch {
        return fail('invalid')
      }
    },
    async listLibraryFiles(binding: PrinterBinding) {
      const b = parse(bindingSchema, binding)
      await getPrinter(b)
      const value = await request(`/api/v1/printers/${b.id}/files`, 'GET')
      try {
        return parseKobraLinkLibrary(value)
      } catch {
        return fail('invalid')
      }
    },
    async startLibraryFile(binding: PrinterBinding, fileId: string) {
      const b = parse(bindingSchema, binding)
      const id = parse(z.string().min(1).max(128), fileId)
      const sessionGeneration = generation
      const current = await getPrinter(b)
      if (current.availability !== 'available') fail('unavailable')
      if (current.printState !== 'standby' && current.printState !== 'complete')
        fail('unsupported_state')
      await request(
        `/api/v1/printers/${b.id}/print`,
        'POST',
        libraryBody(id),
        false,
        sessionGeneration,
      )
      return { accepted: true as const, confirmed: false as const }
    },
    async uploadFile(binding: PrinterBinding, filePath: string, name: string) {
      const b = parse(bindingSchema, binding)
      const sessionGeneration = generation
      const body = await kobraLinkUploadBody(filePath, name)
      const current = await getPrinter(b)
      if (current.availability !== 'available') fail('unavailable')
      const part = body.get('file')
      const sizeBytes = part instanceof Blob ? part.size : 0
      return request(
        `/api/v1/printers/${b.id}/files`,
        'POST',
        body,
        false,
        sessionGeneration,
        kobraLinkUploadDeadlineMs(sizeBytes, timeoutMs),
      )
    },
    supportedControls: KOBRALINK_CONTROLS,
    async controlExtendedPrinter(
      printerId: string,
      input: KobraLinkExtendedCommand,
    ): Promise<KobraLinkControlResult> {
      const command = parse(KobraLinkExtendedCommand, input)
      return sendExtended(
        printerId,
        kobraLinkRequests(command),
        command.action === 'home' || command.action === 'start_print',
      )
    },
    supportedBridgeControls: KOBRALINK_BRIDGE_CONTROLS,
    async controlBridgePrinter(
      printerId: string,
      input: KobraLinkBridgeCommand,
    ): Promise<KobraLinkControlResult> {
      const command = parse(KobraLinkBridgeCommand, input)
      return sendExtended(
        printerId,
        [{ path: KOBRALINK_BRIDGE_PATHS[command.action], body: command.args }],
        command.action === 'axis' ||
          command.action === 'axis_off' ||
          command.action === 'ams_feed',
      )
    },
    /**
     * NatHacks/Kobralink 5a5e5d9b1e3b9ad4f0760672cf7dc4bb8c85f5e1:
     * apps/api/src/core/core.controller.ts exposes POST print/{pause,resume,cancel}
     * with 204. Acceptance does not confirm the physical printer state.
     */
    async controlPrinter(
      printerId: string,
      action: KobraLinkControlAction,
    ): Promise<KobraLinkControlResult> {
      const id = parse(bindingSchema.shape.id, printerId)
      const command = parse(z.enum(['pause', 'resume', 'cancel']), action)
      const sessionGeneration = generation
      requireLifecycleState(
        await preflightPrinter(id, sessionGeneration),
        command,
      )
      const response = await request(
        `/api/v1/printers/${id}/print/${command}`,
        'POST',
        undefined,
        false,
        sessionGeneration,
      )
      if (response !== null) fail('invalid')
      return { accepted: true, confirmed: false }
    },
    /** Read-only discovery snapshot used before any onboarding write. */
    async listPrinterIdentities(): Promise<PrinterIdentity[]> {
      return parse(
        z.array(z.unknown()).max(256),
        await request('/api/v1/printers', 'GET'),
      ).map(identify)
    },
    /**
     * Exactly one create request for first discovery: never retried, never
     * reconciled here and never sends a port (upstream uses its fixed printer
     * port). A lost response must be reconciled by the durable caller.
     */
    async createPrinter(input: {
      ip: string
      name: string
    }): Promise<PrinterIdentity> {
      const data = parse(
        z.strictObject({ ip: z.ipv4(), name: z.string().min(1).max(64) }),
        input,
      )
      originOnly(`http://${data.ip}`)
      if (creating) fail('unavailable')
      creating = true
      try {
        return identify(
          await request('/api/v1/printers', 'POST', {
            ip: data.ip,
            name: data.name,
          }),
        )
      } finally {
        creating = false
      }
    },
    /**
     * Compensation for a printer row the caller proved it created. Identity is
     * rechecked first; the delete itself is sent at most once.
     */
    async deleteOwnedPrinter(
      binding: PrinterBinding,
    ): Promise<{ deleted: true }> {
      const current = await getPrinter(binding)
      await request(
        `/api/v1/printers/${encodeURIComponent(current.id)}`,
        'DELETE',
      )
      return { deleted: true }
    },
    getPrinter,
    getPrinterObservation,
    async createOrReconcile(input: {
      ip: string
      deviceId: string
      name: string
    }) {
      const data = parse(
        z.strictObject({
          ip: z.ipv4(),
          deviceId: text,
          name: z.string().min(1).max(64),
        }),
        input,
      )
      originOnly(`http://${data.ip}`)
      if (creating) fail('unavailable')
      creating = true
      try {
        const find = async () => {
          const matches = (await listPrinters()).filter(
            (p) => p.deviceId === data.deviceId,
          )
          if (matches.length > 1) fail('identity_changed')
          return matches[0]
        }
        const existing = await find()
        if (existing) return existing
        try {
          const result = parse(
            printerSchema,
            await request('/api/v1/printers', 'POST', {
              ip: data.ip,
              name: data.name,
            }),
          )
          if (result.deviceId !== data.deviceId) fail('identity_changed')
          return sanitize(result)
        } catch (error) {
          if (
            !(error instanceof KobraLinkError) ||
            !['unavailable', 'timeout'].includes(error.code)
          )
            throw error
          const found = await find()
          if (found) return found
          throw error
        }
      } finally {
        creating = false
      }
    },
    async reconnect(
      binding: PrinterBinding,
    ): Promise<{ accepted: true; confirmed: false }> {
      const current = await getPrinter(binding)
      if (current.availability !== 'disconnected') fail('unavailable')
      const wire = parse(
        printerSchema,
        await request(
          `/api/v1/printers/${encodeURIComponent(current.id)}`,
          'GET',
        ),
      )
      sanitize(wire, binding)
      if (
        !observe(wire, binding).connectionReason ||
        wire.live?.connected !== false
      )
        fail('unavailable')
      await request(
        `/api/v1/printers/${encodeURIComponent(current.id)}/reconnect`,
        'POST',
      )
      return { accepted: true, confirmed: false }
    },
  }
}
