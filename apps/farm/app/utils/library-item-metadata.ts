/**
 * Item metadata editing for the library detail view (issue #993).
 * Pure request, validation and state helpers; the server stays the authority.
 */

export interface ItemMetadata {
  id: string
  title: string
  tags: string[]
  archived: boolean
  createdAt: number
  notes: string
  metadataRevision: number
}

export interface MetadataDraft {
  title: string
  /** One tag per line, so tags that contain commas stay intact. */
  tagsText: string
  notes: string
}

export interface MetadataPatchBody {
  expectedMetadataRevision: number
  title?: string
  tags?: string[]
  notes?: string
}

export interface MetadataRequestInit {
  method?: 'PATCH'
  body?: MetadataPatchBody
  signal: AbortSignal
  retry: 0
  timeout: number
}

/** `$fetch`-shaped transport, injected so tests use small fake responses. */
export type MetadataFetch = (
  url: string,
  init: MetadataRequestInit,
) => Promise<unknown>

export const METADATA_LIMITS = {
  title: 200,
  tags: 32,
  tag: 64,
  notes: 2000,
} as const

const REQUEST_TIMEOUT_MS = 15_000
const CONTROL = /[\p{Cc}\p{Cs}]/u

export function metadataUrl(farmId: string, itemId: string) {
  return `/api/farms/${encodeURIComponent(farmId)}/library/items/${encodeURIComponent(itemId)}`
}

/** Identity of the farm and item a request or draft belongs to. */
export function metadataKey(farmId: string, itemId: string) {
  return `${farmId}\u0000${itemId}`
}

export function draftFrom(item: ItemMetadata): MetadataDraft {
  return {
    title: item.title,
    tagsText: item.tags.join('\n'),
    notes: item.notes,
  }
}

/** Trims each line and removes exact duplicates, keeping case and order. */
export function parseTags(text: string): string[] {
  const tags = text
    .split(/\r\n|\r|\n/)
    .map((tag) => tag.trim())
    .filter(Boolean)
  return [...new Set(tags)]
}

export interface DraftErrors {
  title?: string
  tags?: string
  notes?: string
}

export function validateDraft(draft: MetadataDraft): DraftErrors {
  const errors: DraftErrors = {}
  const title = draft.title.trim()
  if (!title) errors.title = 'Informe um título.'
  else if (title.length > METADATA_LIMITS.title)
    errors.title = `Use no máximo ${METADATA_LIMITS.title} caracteres.`
  else if (CONTROL.test(title))
    errors.title = 'Remova caracteres de controle do título.'
  const tags = parseTags(draft.tagsText)
  if (tags.length > METADATA_LIMITS.tags)
    errors.tags = `Use no máximo ${METADATA_LIMITS.tags} etiquetas.`
  else if (tags.some((tag) => tag.length > METADATA_LIMITS.tag))
    errors.tags = `Cada etiqueta pode ter no máximo ${METADATA_LIMITS.tag} caracteres.`
  else if (tags.some((tag) => CONTROL.test(tag)))
    errors.tags = 'Remova caracteres de controle das etiquetas.'
  if (draft.notes.length > METADATA_LIMITS.notes)
    errors.notes = `Use no máximo ${METADATA_LIMITS.notes} caracteres.`
  else if (draft.notes.includes('\u0000'))
    errors.notes = 'Remova caracteres nulos das observações.'
  return errors
}

/** Only the fields that differ from the loaded item, guarded by its revision. */
export function buildPatch(
  item: ItemMetadata,
  draft: MetadataDraft,
): MetadataPatchBody | null {
  const body: MetadataPatchBody = {
    expectedMetadataRevision: item.metadataRevision,
  }
  const title = draft.title.trim()
  if (title !== item.title) body.title = title
  const tags = parseTags(draft.tagsText)
  if (
    tags.length !== item.tags.length ||
    tags.some((tag, index) => tag !== item.tags[index])
  )
    body.tags = tags
  if (draft.notes !== item.notes) body.notes = draft.notes
  return Object.keys(body).length > 1 ? body : null
}

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string')

/** Accepts only the frozen `{ item }` shape for the requested item. */
export function parseItemMetadata(
  body: unknown,
  itemId: string,
): ItemMetadata | null {
  if (typeof body !== 'object' || body === null) return null
  const item = (body as { item?: unknown }).item
  if (typeof item !== 'object' || item === null) return null
  const v = item as Record<string, unknown>
  if (
    v.id !== itemId ||
    typeof v.title !== 'string' ||
    !isStringArray(v.tags) ||
    typeof v.archived !== 'boolean' ||
    typeof v.createdAt !== 'number' ||
    typeof v.notes !== 'string' ||
    typeof v.metadataRevision !== 'number' ||
    !Number.isSafeInteger(v.metadataRevision) ||
    v.metadataRevision < 0
  )
    return null
  return {
    id: v.id,
    title: v.title,
    tags: [...v.tags],
    archived: v.archived,
    createdAt: v.createdAt,
    notes: v.notes,
    metadataRevision: v.metadataRevision,
  }
}

function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const e = error as {
    statusCode?: unknown
    status?: unknown
    response?: { status?: unknown }
  }
  const status = e.statusCode ?? e.status ?? e.response?.status
  return typeof status === 'number' ? status : undefined
}

export type LoadResult =
  | { kind: 'ok'; item: ItemMetadata }
  | { kind: 'aborted' }
  | {
      kind: 'error'
      reason:
        | 'unauthorized'
        | 'forbidden'
        | 'not-found'
        | 'invalid-response'
        | 'unavailable'
    }

export async function loadItemMetadata(
  fetcher: MetadataFetch,
  farmId: string,
  itemId: string,
  signal: AbortSignal,
): Promise<LoadResult> {
  try {
    const body = await fetcher(metadataUrl(farmId, itemId), {
      signal,
      retry: 0,
      timeout: REQUEST_TIMEOUT_MS,
    })
    if (signal.aborted) return { kind: 'aborted' }
    const item = parseItemMetadata(body, itemId)
    return item
      ? { kind: 'ok', item }
      : { kind: 'error', reason: 'invalid-response' }
  } catch (error) {
    if (signal.aborted) return { kind: 'aborted' }
    const status = statusOf(error)
    if (status === 401) return { kind: 'error', reason: 'unauthorized' }
    if (status === 403) return { kind: 'error', reason: 'forbidden' }
    if (status === 404) return { kind: 'error', reason: 'not-found' }
    return { kind: 'error', reason: 'unavailable' }
  }
}

export type SaveResult =
  | { kind: 'ok'; item: ItemMetadata }
  | { kind: 'aborted' }
  | { kind: 'conflict' }
  | { kind: 'unauthorized' }
  | { kind: 'forbidden' }
  | { kind: 'not-found' }
  | { kind: 'invalid' }
  /** No confirmation either way: the write may have been committed. */
  | { kind: 'unknown' }

/** One PATCH attempt; never retried, so a committed write is not replayed. */
export async function saveItemMetadata(
  fetcher: MetadataFetch,
  farmId: string,
  itemId: string,
  body: MetadataPatchBody,
  signal: AbortSignal,
): Promise<SaveResult> {
  try {
    const response = await fetcher(metadataUrl(farmId, itemId), {
      method: 'PATCH',
      body,
      signal,
      retry: 0,
      timeout: REQUEST_TIMEOUT_MS,
    })
    if (signal.aborted) return { kind: 'aborted' }
    const item = parseItemMetadata(response, itemId)
    return item ? { kind: 'ok', item } : { kind: 'unknown' }
  } catch (error) {
    if (signal.aborted) return { kind: 'aborted' }
    switch (statusOf(error)) {
      case 400:
      case 413:
      case 415:
        return { kind: 'invalid' }
      case 401:
        return { kind: 'unauthorized' }
      case 403:
        return { kind: 'forbidden' }
      case 404:
        return { kind: 'not-found' }
      case 409:
        return { kind: 'conflict' }
      default:
        return { kind: 'unknown' }
    }
  }
}

/**
 * Hands out one current request at a time. Starting another request or
 * cancelling aborts the previous one, and `isCurrent` turns false so a late
 * answer is never applied to a different farm or item.
 */
export function createRequestScope() {
  let controller: AbortController | null = null
  let serial = 0
  return {
    begin(key: string) {
      controller?.abort()
      const own = new AbortController()
      controller = own
      const id = ++serial
      return {
        key,
        signal: own.signal,
        isCurrent: () => id === serial && !own.signal.aborted,
      }
    },
    cancel() {
      serial += 1
      controller?.abort()
      controller = null
    },
  }
}

export type EditorPhase =
  | 'loading'
  | 'load-error'
  | 'ready'
  | 'saving'
  | 'conflict'
  | 'unconfirmed'
  | 'stopped'

export interface EditorState {
  key: string
  phase: EditorPhase
  item: ItemMetadata | null
  draft: MetadataDraft
  errors: DraftErrors
  /** Problem to announce as an alert. */
  alert: string
  /** Confirmation to announce as a status. */
  status: string
}

const emptyDraft: MetadataDraft = { title: '', tagsText: '', notes: '' }

export function openEditor(key: string): EditorState {
  return {
    key,
    phase: 'loading',
    item: null,
    draft: emptyDraft,
    errors: {},
    alert: '',
    status: '',
  }
}

/** Starts an explicit reload; the draft stays visible until fresh data arrives. */
export function startReload(state: EditorState): EditorState {
  return { ...state, phase: 'loading', alert: '', status: '' }
}

const loadErrorText = {
  unauthorized: 'Sua sessão terminou. Entre novamente para ver este item.',
  forbidden: 'Esta conta não pode ver os dados deste item.',
  'not-found': 'Item não encontrado.',
  'invalid-response':
    'Não foi possível confirmar os dados recebidos. Recarregue o item.',
  unavailable: 'Não foi possível carregar os dados do item. Recarregue o item.',
} as const

/** Applies a GET result; an explicit reload replaces the draft with server data. */
export function applyLoad(
  state: EditorState,
  key: string,
  result: LoadResult,
): EditorState {
  if (key !== state.key || result.kind === 'aborted') return state
  if (result.kind === 'error')
    return {
      ...state,
      phase: 'load-error',
      alert: loadErrorText[result.reason],
      status: '',
    }
  return {
    ...state,
    phase: 'ready',
    item: result.item,
    draft: draftFrom(result.item),
    errors: {},
    alert: '',
    status: '',
  }
}

export function editDraft(
  state: EditorState,
  field: keyof MetadataDraft,
  value: string,
): EditorState {
  if (state.phase === 'loading' || state.phase === 'saving') return state
  const errorField: keyof DraftErrors = field === 'tagsText' ? 'tags' : field
  const { [errorField]: _cleared, ...errors } = state.errors
  return {
    ...state,
    draft: { ...state.draft, [field]: value },
    errors,
    status: '',
  }
}

/** Validates and, when allowed, moves to `saving` with the body to send once. */
export function prepareSave(state: EditorState): {
  state: EditorState
  body: MetadataPatchBody | null
} {
  if (state.phase !== 'ready' || !state.item) return { state, body: null }
  const errors = validateDraft(state.draft)
  if (Object.keys(errors).length)
    return {
      state: {
        ...state,
        errors,
        alert: 'Revise os campos destacados.',
        status: '',
      },
      body: null,
    }
  const body = buildPatch(state.item, state.draft)
  if (!body)
    return {
      state: {
        ...state,
        errors: {},
        alert: '',
        status: 'Nenhuma alteração para salvar.',
      },
      body: null,
    }
  return {
    state: { ...state, phase: 'saving', errors: {}, alert: '', status: '' },
    body,
  }
}

const saveAlert = {
  conflict:
    'Outra pessoa alterou este item. Seu texto foi mantido. Recarregue o item para ver os dados atuais; o texto não salvo será descartado.',
  unknown:
    'Não foi possível confirmar se as alterações foram salvas. Recarregue o item antes de editar de novo; o texto não salvo será descartado.',
  unauthorized: 'Sua sessão terminou. Entre novamente para editar este item.',
  forbidden: 'Seu papel nesta farm não permite editar este item.',
  'not-found': 'Item não encontrado.',
  invalid: 'O servidor recusou os dados. Revise os campos e tente novamente.',
} as const

/** Applies a PATCH result; failures always keep the typed draft. */
export function applySave(
  state: EditorState,
  key: string,
  result: SaveResult,
): EditorState {
  if (key !== state.key || state.phase !== 'saving') return state
  switch (result.kind) {
    case 'ok':
      return {
        ...state,
        phase: 'ready',
        item: result.item,
        draft: draftFrom(result.item),
        errors: {},
        alert: '',
        status: 'Dados do item salvos.',
      }
    case 'aborted':
    case 'unknown':
      return { ...state, phase: 'unconfirmed', alert: saveAlert.unknown }
    case 'conflict':
      return { ...state, phase: 'conflict', alert: saveAlert.conflict }
    case 'invalid':
      return { ...state, phase: 'ready', alert: saveAlert.invalid }
    case 'unauthorized':
    case 'forbidden':
    case 'not-found':
      return { ...state, phase: 'stopped', alert: saveAlert[result.kind] }
  }
}

/** Fixed page of suggestions asked of the server; never all library items. */
export const TAG_SUGGESTION_LIMIT = 20
/** Pause after typing before asking for suggestions. */
export const TAG_SUGGESTION_DEBOUNCE_MS = 300

export function tagSuggestionsUrl(farmId: string, prefix: string) {
  // URLSearchParams keeps %, _ and commas literal for the server's prefix match.
  const query = new URLSearchParams({
    prefix,
    limit: String(TAG_SUGGESTION_LIMIT),
  })
  return `/api/farms/${encodeURIComponent(farmId)}/library/tags?${query}`
}

/** The last line of the tag text is the one suggestions complete or add. */
export function lastTagLine(tagsText: string) {
  const lines = tagsText.split(/\r\n|\r|\n/)
  return lines[lines.length - 1]!
}

/**
 * Prefix sent for the last tag line, trimmed like the server; null when the
 * line could never match a valid tag, so nothing is requested.
 */
export function tagSuggestionPrefix(tagsText: string): string | null {
  const prefix = lastTagLine(tagsText).trim()
  if (prefix.length > METADATA_LIMITS.tag || CONTROL.test(prefix)) return null
  return prefix
}

/** Identity of a suggestion request: farm, item and the exact prefix. */
export function tagSuggestionKey(
  farmId: string,
  itemId: string,
  prefix: string,
) {
  return `${metadataKey(farmId, itemId)}\u0000${prefix}`
}

/** Accepts only a bounded `{ tags }` list of valid, distinct tags. */
export function parseTagSuggestions(body: unknown): string[] | null {
  if (typeof body !== 'object' || body === null) return null
  const tags = (body as { tags?: unknown }).tags
  if (!isStringArray(tags) || tags.length > TAG_SUGGESTION_LIMIT) return null
  if (
    tags.some(
      (tag) =>
        !tag.trim() || tag.length > METADATA_LIMITS.tag || CONTROL.test(tag),
    )
  )
    return null
  return [...new Set(tags)]
}

export type TagSuggestionResult =
  { kind: 'ok'; tags: string[] } | { kind: 'aborted' } | { kind: 'error' }

/** One read-only GET; failures only hide suggestions, manual entry stays. */
export async function loadTagSuggestions(
  fetcher: MetadataFetch,
  farmId: string,
  prefix: string,
  signal: AbortSignal,
): Promise<TagSuggestionResult> {
  try {
    const body = await fetcher(tagSuggestionsUrl(farmId, prefix), {
      signal,
      retry: 0,
      timeout: REQUEST_TIMEOUT_MS,
    })
    if (signal.aborted) return { kind: 'aborted' }
    const tags = parseTagSuggestions(body)
    return tags ? { kind: 'ok', tags } : { kind: 'error' }
  } catch {
    return signal.aborted ? { kind: 'aborted' } : { kind: 'error' }
  }
}

/** Suggestions that would not duplicate a tag already on another line. */
export function usableSuggestions(tags: string[], tagsText: string) {
  const lines = tagsText.split(/\r\n|\r|\n/)
  const others = new Set(parseTags(lines.slice(0, -1).join('\n')))
  const current = lastTagLine(tagsText).trim()
  return tags.filter((tag) => !others.has(tag) && tag !== current)
}

/**
 * Puts `tag` on the last tag line of the editor's draft, leaving every other
 * line, the title and notes untouched. Refuses (returns the same state) when
 * the farm, item or last-line prefix changed since the suggestion was asked
 * for, or when the tag would be an exact duplicate.
 */
export function selectTagSuggestion(
  state: EditorState,
  requestKey: string,
  tag: string,
): EditorState {
  if (state.phase === 'stopped') return state
  const prefix = tagSuggestionPrefix(state.draft.tagsText)
  if (prefix === null || requestKey !== `${state.key}\u0000${prefix}`)
    return state
  if (!usableSuggestions([tag], state.draft.tagsText).length) return state
  const text = state.draft.tagsText
  const cut = text.length - lastTagLine(text).length
  return editDraft(state, 'tagsText', `${text.slice(0, cut)}${tag}`)
}
