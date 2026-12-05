// SPDX-License-Identifier: AGPL-3.0-or-later
// Browser state for the read-only organizer preview of one library version.
//
// The controller only ever calls the farm-scoped preview endpoint with the
// selected version's digest and three explicit choices. Every input change
// clears the proposal and aborts the request in flight; a completion from an
// older context or generation is ignored. Nothing retries on its own, nothing
// is cached across versions or farms and nothing is saved: the server proposal
// is reduced to domain rectangles before it reaches the view, so the plan
// digest and any server detail stay out of the page.

import type {
  ArrangementProposal,
  RectMm,
} from '../../../../packages/shared/src/print-file/3mf-arrange.ts'
import { MAX_ARRANGEMENT_SPACING_MM } from '../../../../packages/shared/src/print-file/plate-arrangement.ts'
import type { LibraryVersion } from './library-view.ts'

/** Same plate ceiling as the server route. */
export const MAX_PREVIEW_PLATE = 256
/** Upper bound of rendered items; larger replies read as an unknown result. */
export const MAX_PREVIEW_ITEMS = 1024
export const PREVIEW_TIMEOUT_MS = 60_000
export { MAX_ARRANGEMENT_SPACING_MM }

const SHA256 = /^[0-9a-f]{64}$/
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** The selected version, exactly as the library list returned it. */
export type PreviewSource = Pick<
  LibraryVersion,
  | 'id'
  | 'sha256'
  | 'kind'
  | 'storageLocation'
  | 'plateCount'
  | 'deletedAt'
  | 'purgedAt'
>

export interface PreviewContext {
  readonly farmId: string
  readonly version: PreviewSource
}

/** Raw form values; validated before any request. */
export interface PreviewChoicesInput {
  readonly plate: string
  readonly spacingMm: string
  readonly quarterTurns: boolean
}

export interface PreviewChoices {
  readonly plate: number
  readonly spacingMm: number
  readonly quarterTurns: boolean
}

export interface PreviewItemView {
  readonly id: string
  readonly name: string
  readonly quarterTurns: 0 | 1 | 2 | 3
  readonly before: RectMm
  readonly after: RectMm
}

/** Domain values only: no digest, transform, path or algorithm label. */
export interface PreviewView {
  readonly plate: number
  readonly plateCount: number
  readonly bed: RectMm
  readonly effectiveSpacingMm: number
  readonly items: readonly PreviewItemView[]
}

export type PreviewState =
  | { readonly status: 'unsupported'; readonly message: string }
  | { readonly status: 'idle' }
  | { readonly status: 'busy' }
  | { readonly status: 'ready'; readonly view: PreviewView }
  | {
      readonly status: 'error'
      /** refused: the server answered with a reason; unknown: no usable answer. */
      readonly outcome: 'refused' | 'unknown'
      readonly message: string
    }

export type PreviewFetch = (
  url: string,
  options: {
    method: 'POST'
    body: { sha256: string; choices: PreviewChoices }
    signal: AbortSignal
    retry: 0
    timeout: number
  },
) => Promise<unknown>

/** Why a version cannot be previewed, or null when it can. */
export function previewUnsupportedReason(
  context: PreviewContext | null,
): string | null {
  if (!context) return 'Selecione uma versão para ver a prévia.'
  const { farmId, version } = context
  if (!UUID.test(farmId) || !UUID.test(version.id))
    return 'Selecione uma versão para ver a prévia.'
  if (version.kind !== '3mf')
    return 'A prévia de organização vale apenas para arquivos .3mf.'
  if (version.storageLocation === 'connector')
    return 'A prévia de organização não está disponível para arquivos guardados no Connector.'
  if (version.storageLocation !== 'server')
    return 'Local de armazenamento desta versão não informado. A prévia não está disponível.'
  if (version.deletedAt !== null || version.purgedAt !== null)
    return 'Esta versão foi excluída. A prévia não está disponível.'
  if (!SHA256.test(version.sha256))
    return 'Não foi possível identificar o arquivo desta versão.'
  if (plateOptions(version).length === 0)
    return 'O número de placas desta versão não foi informado. A prévia não está disponível.'
  return null
}

/** Plate numbers known from the version metadata; never guessed. */
export function plateOptions(version: Pick<PreviewSource, 'plateCount'>) {
  const count = version.plateCount
  if (!Number.isSafeInteger(count) || count < 1) return []
  return Array.from(
    { length: Math.min(count, MAX_PREVIEW_PLATE) },
    (_, i) => i + 1,
  )
}

export type ChoicesResult =
  | { readonly ok: true; readonly choices: PreviewChoices }
  | {
      readonly ok: false
      readonly field: 'plate' | 'spacingMm'
      readonly message: string
    }

export function parsePreviewChoices(
  version: Pick<PreviewSource, 'plateCount'>,
  input: PreviewChoicesInput,
): ChoicesResult {
  const plate = /^\d{1,3}$/.test(input.plate.trim()) ? Number(input.plate) : NaN
  if (!plateOptions(version).includes(plate))
    return {
      ok: false,
      field: 'plate',
      message: 'Escolha uma placa do arquivo.',
    }
  const raw = input.spacingMm.trim().replace(',', '.')
  const spacingMm = /^\d{1,2}(\.\d{1,2})?$/.test(raw) ? Number(raw) : NaN
  if (
    !Number.isFinite(spacingMm) ||
    spacingMm < 0 ||
    spacingMm > MAX_ARRANGEMENT_SPACING_MM
  )
    return {
      ok: false,
      field: 'spacingMm',
      message: `Informe um espaçamento entre 0 e ${MAX_ARRANGEMENT_SPACING_MM} mm, com até duas casas decimais.`,
    }
  return {
    ok: true,
    choices: { plate, spacingMm, quarterTurns: input.quarterTurns === true },
  }
}

export function previewUrl(context: PreviewContext): string {
  return `/api/farms/${encodeURIComponent(context.farmId)}/library/versions/${encodeURIComponent(context.version.id)}/organize-preview`
}

// ------------------------------------------------------- response checks

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

function rect(value: unknown): RectMm | null {
  if (!value || typeof value !== 'object') return null
  const r = value as Record<string, unknown>
  if (!finite(r.minX) || !finite(r.minY) || !finite(r.maxX) || !finite(r.maxY))
    return null
  if (r.maxX < r.minX || r.maxY < r.minY) return null
  return { minX: r.minX, minY: r.minY, maxX: r.maxX, maxY: r.maxY }
}

/**
 * Reduces an untrusted reply to domain values for the requested plate, or
 * null when it is not a well-formed proposal for exactly that request.
 */
export function previewViewFrom(
  body: unknown,
  requested: PreviewChoices,
): PreviewView | null {
  if (!body || typeof body !== 'object') return null
  const reply = body as { ok?: unknown; proposal?: unknown }
  if (
    reply.ok !== true ||
    !reply.proposal ||
    typeof reply.proposal !== 'object'
  )
    return null
  const proposal = reply.proposal as Partial<
    Record<keyof ArrangementProposal, unknown>
  >
  const bed = rect(proposal.bedMm)
  if (
    !bed ||
    bed.maxX <= bed.minX ||
    bed.maxY <= bed.minY ||
    proposal.plate !== requested.plate ||
    !Number.isSafeInteger(proposal.plateCount) ||
    (proposal.plateCount as number) < requested.plate ||
    !finite(proposal.effectiveSpacingMm) ||
    proposal.effectiveSpacingMm < 0 ||
    !Array.isArray(proposal.items) ||
    proposal.items.length > MAX_PREVIEW_ITEMS
  )
    return null
  const items: PreviewItemView[] = []
  for (const entry of proposal.items as unknown[]) {
    if (!entry || typeof entry !== 'object') return null
    const item = entry as Record<string, unknown>
    const key = item.key as Record<string, unknown> | null | undefined
    const before = rect(item.beforeMm)
    const after = rect(item.afterMm)
    const turns = item.quarterTurns
    if (
      !key ||
      typeof key !== 'object' ||
      !Number.isSafeInteger(key.buildIndex) ||
      typeof key.name !== 'string' ||
      !before ||
      !after ||
      (turns !== 0 && turns !== 1 && turns !== 2 && turns !== 3)
    )
      return null
    const index = key.buildIndex as number
    items.push({
      id: `item-${index}`,
      name: key.name.trim().slice(0, 120) || `Objeto ${index + 1}`,
      quarterTurns: turns,
      before,
      after,
    })
  }
  return {
    plate: requested.plate,
    plateCount: proposal.plateCount as number,
    bed,
    effectiveSpacingMm: proposal.effectiveSpacingMm,
    items,
  }
}

// ---------------------------------------------------------------- errors

const SAFE_REASON = /^[^\u0000-\u001f\u007f<>]{1,240}$/

function failureFrom(
  cause: unknown,
): Extract<PreviewState, { status: 'error' }> {
  const response =
    cause && typeof cause === 'object' && 'response' in cause
      ? (cause as { response?: unknown }).response
      : undefined
  const code =
    response && typeof response === 'object' && 'status' in response
      ? (response as { status?: unknown }).status
      : undefined
  const data =
    cause && typeof cause === 'object' && 'data' in cause
      ? (cause as { data?: unknown }).data
      : undefined
  const reason =
    data &&
    typeof data === 'object' &&
    'message' in data &&
    typeof (data as { message?: unknown }).message === 'string' &&
    SAFE_REASON.test((data as { message: string }).message)
      ? (data as { message: string }).message
      : undefined
  const refused = (message: string) =>
    ({ status: 'error', outcome: 'refused', message }) as const
  switch (code) {
    case 401:
      return refused('Entre novamente para usar a biblioteca.')
    case 403:
      return refused('Seu papel nesta farm não permite esta ação.')
    case 404:
      return refused('Versão não encontrada nesta farm. Atualize a lista.')
    // Fixed pt-BR domain reasons from the organizer: safe to show as sent.
    case 408:
    case 409:
    case 422:
    case 429:
      return refused(
        reason ?? 'O arquivo não permite gerar a prévia com estas escolhas.',
      )
    default:
      return {
        status: 'error',
        outcome: 'unknown',
        message:
          'Não foi possível gerar a prévia. Nada foi alterado. Gere a prévia novamente quando quiser.',
      }
  }
}

// ------------------------------------------------------------ controller

export interface PreviewController {
  readonly state: () => PreviewState
  /** Any change of source, farm, version or choices clears the proposal. */
  setInput(context: PreviewContext | null, input: PreviewChoicesInput): void
  /** Explicit user generation; ignored while one is in flight. */
  generate(): Promise<void>
  dispose(): void
}

function inputKey(context: PreviewContext | null, input: PreviewChoicesInput) {
  return JSON.stringify([
    context?.farmId,
    context?.version.id,
    context?.version.sha256,
    context?.version.kind,
    context?.version.storageLocation,
    context?.version.plateCount,
    context?.version.deletedAt,
    context?.version.purgedAt,
    input.plate,
    input.spacingMm,
    input.quarterTurns,
  ])
}

export function createOrganizerPreviewController(options: {
  fetch: PreviewFetch
  onChange: (state: PreviewState) => void
  timeoutMs?: number
}): PreviewController {
  let context: PreviewContext | null = null
  let input: PreviewChoicesInput = {
    plate: '1',
    spacingMm: '0',
    quarterTurns: false,
  }
  let key = ''
  let generation = 0
  let inFlight: AbortController | null = null
  let disposed = false
  let current: PreviewState = {
    status: 'unsupported',
    message: previewUnsupportedReason(null)!,
  }

  const set = (next: PreviewState) => {
    current = next
    if (!disposed) options.onChange(next)
  }
  const resting = (): PreviewState => {
    const reason = previewUnsupportedReason(context)
    return reason
      ? { status: 'unsupported', message: reason }
      : { status: 'idle' }
  }
  const cancel = () => {
    generation += 1
    inFlight?.abort()
    inFlight = null
  }

  return {
    state: () => current,
    setInput(nextContext, nextInput) {
      const nextKey = inputKey(nextContext, nextInput)
      if (nextKey === key) return
      key = nextKey
      context = nextContext
        ? { farmId: nextContext.farmId, version: { ...nextContext.version } }
        : null
      input = { ...nextInput }
      cancel()
      set(resting())
    },
    async generate() {
      if (disposed || inFlight || !context || previewUnsupportedReason(context))
        return
      const parsed = parsePreviewChoices(context.version, input)
      if (!parsed.ok) {
        set({ status: 'error', outcome: 'refused', message: parsed.message })
        return
      }
      const mine = ++generation
      const request = (inFlight = new AbortController())
      const captured = context
      const active = () =>
        !disposed && generation === mine && context === captured
      set({ status: 'busy' })
      try {
        const body = await options.fetch(previewUrl(captured), {
          method: 'POST',
          body: { sha256: captured.version.sha256, choices: parsed.choices },
          signal: request.signal,
          retry: 0,
          timeout: options.timeoutMs ?? PREVIEW_TIMEOUT_MS,
        })
        if (!active()) return
        const view = previewViewFrom(body, parsed.choices)
        set(
          view
            ? { status: 'ready', view }
            : failureFrom(new Error('Invalid organizer preview response')),
        )
      } catch (cause) {
        if (!active()) return
        set(failureFrom(cause))
      } finally {
        if (inFlight === request) inFlight = null
      }
    },
    dispose() {
      disposed = true
      cancel()
    },
  }
}

// ------------------------------------------------------------- projection

export interface BedProjection {
  readonly width: number
  readonly height: number
  rect(r: RectMm): { x: number; y: number; width: number; height: number }
}

/**
 * Plate frame to SVG: X grows right from bed.minX; Y grows up on the plate
 * and down on screen, so it is flipped against bed.maxY. A nonzero bed
 * minimum keeps its own origin.
 */
export function projectBed(bed: RectMm, width = 320): BedProjection {
  const spanX = bed.maxX - bed.minX
  const spanY = bed.maxY - bed.minY
  const scale = width / spanX
  const round = (n: number) => Math.round(n * 100) / 100
  return {
    width,
    height: round(spanY * scale),
    rect: (r) => ({
      x: round((r.minX - bed.minX) * scale),
      y: round((bed.maxY - r.maxY) * scale),
      width: round((r.maxX - r.minX) * scale),
      height: round((r.maxY - r.minY) * scale),
    }),
  }
}

const mm = (n: number) =>
  `${n.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`

export function describeRect(r: RectMm): string {
  return `X ${mm(r.minX)} a ${mm(r.maxX)} mm, Y ${mm(r.minY)} a ${mm(r.maxY)} mm`
}

export function describeTurns(turns: 0 | 1 | 2 | 3): string {
  return turns === 0 ? 'sem giro' : `${turns * 90}° no sentido anti-horário`
}

export function describeView(view: PreviewView) {
  return {
    summary: `Placa ${view.plate} de ${view.plateCount}: área de impressão ${describeRect(view.bed)}. Espaçamento usado: ${mm(view.effectiveSpacingMm)} mm. ${view.items.length} objeto(s).`,
    rows: view.items.map((item) => ({
      id: item.id,
      cells: {
        name: item.name,
        before: describeRect(item.before),
        after: describeRect(item.after),
        turns: describeTurns(item.quarterTurns),
      },
    })),
  }
}
