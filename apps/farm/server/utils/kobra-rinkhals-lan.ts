/**
 * Kobra Rinkhals LAN Moonraker fallback adapter.
 *
 * Safety invariants:
 * - Heating and drying start are permanently disabled (`RINKHALS_HEAT_ENABLED = false`).
 *   Any temperature or dry-start request is refused locally with `RINKHALS_HEAT_DISABLED`
 *   and zero HTTP calls.
 * - Print start is never invoked over Rinkhals LAN (`NOT_LAN`); uploads are strictly
 *   `store_only` (`print: false`).
 */

export const RINKHALS_HEAT_ENABLED = false as const

export type KobraRinkhalsErrorCode =
  | 'RINKHALS_HEAT_DISABLED'
  | 'NOT_LAN'
  | 'INVALID_BASE_URL'
  | 'INVALID_ARGUMENT'
  | 'HTTP_ERROR'

export class KobraRinkhalsError extends Error {
  readonly code: KobraRinkhalsErrorCode
  readonly status: number | undefined

  constructor(code: KobraRinkhalsErrorCode, detail: string, status?: number) {
    super(`${code}: ${detail}`)
    this.name = 'KobraRinkhalsError'
    this.code = code
    this.status = status
  }
}

export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>

export type JogAxis = 'X' | 'Y' | 'Z' | 'x' | 'y' | 'z'

export interface UploadStoreOnlyInput {
  filename: string
  content: Uint8Array | ArrayBuffer | string
  root?: string
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const SAFE_ROOT_RE = /^[A-Za-z0-9_-]+$/
const SAFE_PIN_RE = /^[A-Za-z0-9_]+$/
const SAFE_OBJECT_RE = /^[A-Za-z0-9_.\s-]+$/

const DEFAULT_STATUS_OBJECTS = [
  'webhooks',
  'print_stats',
  'toolhead',
  'extruder',
  'heater_bed',
  'fan',
  'display_status',
  'virtual_sdcard',
] as const

const DEFAULT_JOG_FEED_RATE = 3000
const MAX_ACE_SLOT = 7

function validateBaseUrl(rawUrl: string): string {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
    throw new KobraRinkhalsError(
      'INVALID_BASE_URL',
      'Base URL must be a non-empty string',
    )
  }
  if (CONTROL_CHAR_RE.test(rawUrl) || rawUrl !== rawUrl.trim()) {
    throw new KobraRinkhalsError(
      'INVALID_BASE_URL',
      'Base URL must not contain control characters or surrounding whitespace',
    )
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new KobraRinkhalsError('INVALID_BASE_URL', 'Base URL is not valid')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new KobraRinkhalsError(
      'INVALID_BASE_URL',
      'Base URL must use http or https',
    )
  }
  if (!parsed.hostname) {
    throw new KobraRinkhalsError(
      'INVALID_BASE_URL',
      'Base URL must include a hostname',
    )
  }
  if (parsed.username || parsed.password) {
    throw new KobraRinkhalsError(
      'INVALID_BASE_URL',
      'Base URL must not contain embedded credentials',
    )
  }
  if (parsed.search || parsed.hash) {
    throw new KobraRinkhalsError(
      'INVALID_BASE_URL',
      'Base URL must not include query parameters or fragments',
    )
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.origin}${normalizedPath}`
}

function validateFilename(filename: string): string {
  if (typeof filename !== 'string' || filename.length === 0) {
    throw new KobraRinkhalsError(
      'INVALID_ARGUMENT',
      'Filename must be a non-empty string',
    )
  }
  if (
    CONTROL_CHAR_RE.test(filename) ||
    filename.startsWith('/') ||
    filename.startsWith('\\') ||
    filename.includes('\\') ||
    filename.split('/').some((part) => part === '..' || part === '')
  ) {
    throw new KobraRinkhalsError(
      'INVALID_ARGUMENT',
      'Filename contains disallowed characters or path traversal',
    )
  }
  return filename
}

function validateRoot(root: string): string {
  if (!SAFE_ROOT_RE.test(root)) {
    throw new KobraRinkhalsError(
      'INVALID_ARGUMENT',
      'File root must contain only alphanumeric characters, underscores, or hyphens',
    )
  }
  return root
}

function normalizeAxis(axis: string): 'X' | 'Y' | 'Z' {
  const upper = axis.toUpperCase()
  if (upper === 'X' || upper === 'Y' || upper === 'Z') {
    return upper
  }
  throw new KobraRinkhalsError(
    'INVALID_ARGUMENT',
    `Unsupported axis "${axis}"; expected X, Y, or Z`,
  )
}

function validateAceSlot(slot: number): number {
  if (!Number.isInteger(slot) || slot < 0 || slot > MAX_ACE_SLOT) {
    throw new KobraRinkhalsError(
      'INVALID_ARGUMENT',
      `ACE slot must be an integer between 0 and ${MAX_ACE_SLOT}`,
    )
  }
  return slot
}

function formatMm(value: number): string {
  return Number(value.toFixed(3)).toString()
}

export class KobraRinkhalsLanClient {
  readonly baseUrl: string
  private readonly fetchImpl: FetchLike

  constructor(baseUrl: string, fetchImpl: FetchLike = globalThis.fetch) {
    this.baseUrl = validateBaseUrl(baseUrl)
    if (typeof fetchImpl !== 'function') {
      throw new KobraRinkhalsError(
        'INVALID_ARGUMENT',
        'fetchImpl must be a function',
      )
    }
    this.fetchImpl = fetchImpl
  }

  private async requestJson<T = unknown>(
    path: string,
    init?: RequestInit,
  ): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, init)
    if (!response.ok) {
      throw new KobraRinkhalsError(
        'HTTP_ERROR',
        `Moonraker request failed with HTTP ${response.status} on ${path}`,
        response.status,
      )
    }
    if (response.status === 204) {
      return {} as T
    }
    const text = await response.text()
    if (text.trim().length === 0) {
      return {} as T
    }
    return JSON.parse(text) as T
  }

  private async runGcode(script: string): Promise<unknown> {
    return await this.requestJson('/printer/gcode/script', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ script }),
    })
  }

  async getStatus(
    objects: readonly string[] = DEFAULT_STATUS_OBJECTS,
  ): Promise<unknown> {
    if (objects.length === 0) {
      throw new KobraRinkhalsError(
        'INVALID_ARGUMENT',
        'At least one Moonraker object name is required',
      )
    }
    for (const name of objects) {
      if (CONTROL_CHAR_RE.test(name) || !SAFE_OBJECT_RE.test(name)) {
        throw new KobraRinkhalsError(
          'INVALID_ARGUMENT',
          `Invalid Moonraker object name "${name}"`,
        )
      }
    }
    const query = objects.map((name) => encodeURIComponent(name)).join('&')
    return await this.requestJson(`/printer/objects/query?${query}`, {
      method: 'GET',
    })
  }

  async listFiles(root = 'gcodes'): Promise<unknown> {
    const safeRoot = validateRoot(root)
    return await this.requestJson(
      `/server/files/list?root=${encodeURIComponent(safeRoot)}`,
      { method: 'GET' },
    )
  }

  async uploadStoreOnly(input: UploadStoreOnlyInput): Promise<unknown> {
    const filename = validateFilename(input.filename)
    const root = validateRoot(input.root ?? 'gcodes')
    const blobPart =
      input.content instanceof Uint8Array
        ? new Uint8Array(input.content)
        : input.content
    const form = new FormData()
    form.append('root', root)
    form.append('print', 'false')
    form.append(
      'file',
      new Blob([blobPart], { type: 'application/octet-stream' }),
      filename,
    )
    return await this.requestJson('/server/files/upload', {
      method: 'POST',
      body: form,
    })
  }

  async pause(): Promise<unknown> {
    return await this.requestJson('/printer/print/pause', { method: 'POST' })
  }

  async resume(): Promise<unknown> {
    return await this.requestJson('/printer/print/resume', { method: 'POST' })
  }

  async cancel(): Promise<unknown> {
    return await this.requestJson('/printer/print/cancel', { method: 'POST' })
  }

  async dryStop(): Promise<unknown> {
    return await this.runGcode('ACE_STOP_DRYING')
  }

  async setFan(speedPercent: number): Promise<unknown> {
    if (
      !Number.isFinite(speedPercent) ||
      speedPercent < 0 ||
      speedPercent > 100
    ) {
      throw new KobraRinkhalsError(
        'INVALID_ARGUMENT',
        'Fan speed must be a finite percentage between 0 and 100',
      )
    }
    const pwm = Math.round((speedPercent / 100) * 255)
    return await this.runGcode(`M106 S${pwm}`)
  }

  async setLight(on: boolean, pin = 'caselight'): Promise<unknown> {
    if (!SAFE_PIN_RE.test(pin)) {
      throw new KobraRinkhalsError(
        'INVALID_ARGUMENT',
        'Light pin name must contain only alphanumeric characters or underscores',
      )
    }
    return await this.runGcode(`SET_PIN PIN=${pin} VALUE=${on ? 1 : 0}`)
  }

  async home(axes?: readonly JogAxis[]): Promise<unknown> {
    if (!axes || axes.length === 0) {
      return await this.runGcode('G28')
    }
    const seen = new Set<'X' | 'Y' | 'Z'>()
    const normalized: ('X' | 'Y' | 'Z')[] = []
    for (const axis of axes) {
      const upper = normalizeAxis(axis)
      if (!seen.has(upper)) {
        seen.add(upper)
        normalized.push(upper)
      }
    }
    return await this.runGcode(`G28 ${normalized.join(' ')}`)
  }

  async jog(
    axis: JogAxis,
    distanceMm: number,
    feedRate: number = DEFAULT_JOG_FEED_RATE,
  ): Promise<unknown> {
    const upper = normalizeAxis(axis)
    if (!Number.isFinite(distanceMm) || distanceMm === 0) {
      throw new KobraRinkhalsError(
        'INVALID_ARGUMENT',
        'Jog distance must be a non-zero finite number',
      )
    }
    if (!Number.isFinite(feedRate) || feedRate <= 0) {
      throw new KobraRinkhalsError(
        'INVALID_ARGUMENT',
        'Jog feed rate must be a positive finite number',
      )
    }
    const script = `G91\nG1 ${upper}${formatMm(distanceMm)} F${Math.round(feedRate)}\nG90`
    return await this.runGcode(script)
  }

  async motorsOff(): Promise<unknown> {
    return await this.runGcode('M84')
  }

  async aceLoad(slot: number): Promise<unknown> {
    const validSlot = validateAceSlot(slot)
    return await this.runGcode(`ACE_CHANGE_TOOL TOOL=${validSlot}`)
  }

  async aceUnload(slot?: number): Promise<unknown> {
    if (slot === undefined) {
      return await this.runGcode('ACE_CHANGE_TOOL TOOL=-1')
    }
    const validSlot = validateAceSlot(slot)
    return await this.runGcode(`ACE_RETRACT INDEX=${validSlot}`)
  }

  async setNozzleTemp(_targetC: number): Promise<never> {
    if (!RINKHALS_HEAT_ENABLED) {
      throw new KobraRinkhalsError(
        'RINKHALS_HEAT_DISABLED',
        'Nozzle heating is disabled over Rinkhals LAN',
      )
    }
    throw new KobraRinkhalsError(
      'RINKHALS_HEAT_DISABLED',
      'Nozzle heating is disabled over Rinkhals LAN',
    )
  }

  async setBedTemp(_targetC: number): Promise<never> {
    if (!RINKHALS_HEAT_ENABLED) {
      throw new KobraRinkhalsError(
        'RINKHALS_HEAT_DISABLED',
        'Bed heating is disabled over Rinkhals LAN',
      )
    }
    throw new KobraRinkhalsError(
      'RINKHALS_HEAT_DISABLED',
      'Bed heating is disabled over Rinkhals LAN',
    )
  }

  async setChamberTemp(_targetC: number): Promise<never> {
    if (!RINKHALS_HEAT_ENABLED) {
      throw new KobraRinkhalsError(
        'RINKHALS_HEAT_DISABLED',
        'Chamber heating is disabled over Rinkhals LAN',
      )
    }
    throw new KobraRinkhalsError(
      'RINKHALS_HEAT_DISABLED',
      'Chamber heating is disabled over Rinkhals LAN',
    )
  }

  async dryStart(_targetC?: number, _durationMinutes?: number): Promise<never> {
    if (!RINKHALS_HEAT_ENABLED) {
      throw new KobraRinkhalsError(
        'RINKHALS_HEAT_DISABLED',
        'ACE drying start is disabled over Rinkhals LAN',
      )
    }
    throw new KobraRinkhalsError(
      'RINKHALS_HEAT_DISABLED',
      'ACE drying start is disabled over Rinkhals LAN',
    )
  }

  async startPrint(_filename: string): Promise<never> {
    throw new KobraRinkhalsError(
      'NOT_LAN',
      'Starting prints over Rinkhals LAN is refused; use uploadStoreOnly',
    )
  }
}
