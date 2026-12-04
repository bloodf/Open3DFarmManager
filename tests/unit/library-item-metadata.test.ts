import { describe, expect, it } from 'vitest'
import {
  applyLoad,
  applySave,
  buildPatch,
  createRequestScope,
  editDraft,
  loadItemMetadata,
  loadTagSuggestions,
  metadataKey,
  openEditor,
  parseTags,
  prepareSave,
  saveItemMetadata,
  selectTagSuggestion,
  startReload,
  TAG_SUGGESTION_LIMIT,
  tagSuggestionKey,
  tagSuggestionPrefix,
  usableSuggestions,
  validateDraft,
  type EditorState,
  type ItemMetadata,
  type MetadataFetch,
  type MetadataRequestInit,
} from '../../apps/farm/app/utils/library-item-metadata.ts'

const FARM = 'farm-a'
const ITEM = '11111111-1111-4111-8111-111111111111'
const KEY = metadataKey(FARM, ITEM)

const item = (over: Partial<ItemMetadata> = {}): ItemMetadata => ({
  id: ITEM,
  title: 'Vaso espiral',
  tags: ['PLA', 'decoração, sala'],
  archived: false,
  createdAt: 1_700_000_000_000,
  notes: '  linha 1\n\nlinha 3  ',
  metadataRevision: 4,
  ...over,
})

function httpError(status: number) {
  return Object.assign(new Error(`HTTP ${status}`), { statusCode: status })
}

/** Records each call and answers with the next queued response. */
function fakeFetch(...answers: (unknown | (() => Promise<unknown>))[]) {
  const calls: { url: string; init: MetadataRequestInit }[] = []
  const fetcher: MetadataFetch = (url, init) => {
    calls.push({ url, init })
    const next = answers.shift()
    if (typeof next === 'function') return (next as () => Promise<unknown>)()
    if (next instanceof Error) return Promise.reject(next)
    return Promise.resolve(next)
  }
  return { fetcher, calls }
}

function ready(over: Partial<ItemMetadata> = {}): EditorState {
  return applyLoad(openEditor(KEY), KEY, { kind: 'ok', item: item(over) })
}

describe('tags and validation', () => {
  it('keeps commas and case, trims lines and removes only exact duplicates', () => {
    expect(parseTags(' PLA \nPla\n\nPLA\r\ndecoração, sala\n')).toEqual([
      'PLA',
      'Pla',
      'decoração, sala',
    ])
  })

  it('enforces title, tag and notes limits like the server', () => {
    const ok = { title: ' Ok ', tagsText: 'a', notes: '' }
    expect(validateDraft(ok)).toEqual({})
    expect(validateDraft({ ...ok, title: '   ' }).title).toBeTruthy()
    expect(validateDraft({ ...ok, title: 'x'.repeat(200) })).toEqual({})
    expect(validateDraft({ ...ok, title: 'x'.repeat(201) }).title).toBeTruthy()
    expect(validateDraft({ ...ok, title: 'a\u0007b' }).title).toBeTruthy()
    const tags = (n: number) =>
      Array.from({ length: n }, (_, i) => `t${i}`).join('\n')
    expect(validateDraft({ ...ok, tagsText: tags(32) })).toEqual({})
    expect(validateDraft({ ...ok, tagsText: tags(33) }).tags).toBeTruthy()
    // Duplicates collapse before the count limit applies.
    expect(validateDraft({ ...ok, tagsText: `${tags(32)}\nt0\nt1` })).toEqual(
      {},
    )
    expect(validateDraft({ ...ok, tagsText: 'y'.repeat(64) })).toEqual({})
    expect(validateDraft({ ...ok, tagsText: 'y'.repeat(65) }).tags).toBeTruthy()
    expect(validateDraft({ ...ok, tagsText: 'a\tb' }).tags).toBeTruthy()
    expect(validateDraft({ ...ok, notes: 'n'.repeat(2000) })).toEqual({})
    expect(validateDraft({ ...ok, notes: 'n'.repeat(2001) }).notes).toBeTruthy()
    expect(validateDraft({ ...ok, notes: 'a\u0000b' }).notes).toBe(
      'Remova caracteres nulos das observações.',
    )
    expect(
      validateDraft({ ...ok, notes: '\n\tlinha\r\n\u0007\u001f  ' }),
    ).toEqual({})
  })

  it('sends only changed fields with the loaded revision, preserving note whitespace', () => {
    const loaded = item()
    expect(
      buildPatch(loaded, {
        title: ' Vaso espiral ',
        tagsText: 'PLA\ndecoração, sala',
        notes: loaded.notes,
      }),
    ).toBeNull()
    expect(
      buildPatch(loaded, {
        title: ' Vaso novo ',
        tagsText: 'decoração, sala\nPLA',
        notes: '\n  só notas  \n',
      }),
    ).toEqual({
      expectedMetadataRevision: 4,
      title: 'Vaso novo',
      tags: ['decoração, sala', 'PLA'],
      notes: '\n  só notas  \n',
    })
  })
})

describe('requests', () => {
  it('loads the frozen DTO from the item URL without retries', async () => {
    const { fetcher, calls } = fakeFetch({ item: item() })
    const result = await loadItemMetadata(
      fetcher,
      FARM,
      ITEM,
      new AbortController().signal,
    )
    expect(result).toEqual({ kind: 'ok', item: item() })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe(`/api/farms/${FARM}/library/items/${ITEM}`)
    expect(calls[0]!.init.method).toBeUndefined()
    expect(calls[0]!.init.retry).toBe(0)
  })

  it('rejects a response for another item or with a bad shape', async () => {
    const signal = new AbortController().signal
    const other = fakeFetch({ item: item({ id: 'other' }) })
    expect(await loadItemMetadata(other.fetcher, FARM, ITEM, signal)).toEqual({
      kind: 'error',
      reason: 'invalid-response',
    })
    const bad = fakeFetch({ item: { ...item(), metadataRevision: '4' } })
    expect(await loadItemMetadata(bad.fetcher, FARM, ITEM, signal)).toEqual({
      kind: 'error',
      reason: 'invalid-response',
    })
    const negative = fakeFetch({ item: item({ metadataRevision: -1 }) })
    expect(
      await loadItemMetadata(negative.fetcher, FARM, ITEM, signal),
    ).toEqual({ kind: 'error', reason: 'invalid-response' })
  })

  it('maps GET failures to a reason with a reload', async () => {
    const signal = new AbortController().signal
    const cases = [
      [401, 'unauthorized'],
      [404, 'not-found'],
      [503, 'unavailable'],
    ] as const
    for (const [status, reason] of cases) {
      const { fetcher } = fakeFetch(httpError(status))
      const result = await loadItemMetadata(fetcher, FARM, ITEM, signal)
      expect(result).toEqual({ kind: 'error', reason })
      const state = applyLoad(openEditor(KEY), KEY, result)
      expect(state.phase).toBe('load-error')
      expect(state.alert).toBeTruthy()
    }
  })

  it('PATCHes once with the strict body and returns the new revision', async () => {
    const updated = item({ title: 'Vaso novo', metadataRevision: 5 })
    const { fetcher, calls } = fakeFetch({ item: updated })
    const body = { expectedMetadataRevision: 4, title: 'Vaso novo' }
    const result = await saveItemMetadata(
      fetcher,
      FARM,
      ITEM,
      body,
      new AbortController().signal,
    )
    expect(result).toEqual({ kind: 'ok', item: updated })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.init).toMatchObject({ method: 'PATCH', retry: 0, body })
    expect(Object.keys(calls[0]!.init.body!).sort()).toEqual([
      'expectedMetadataRevision',
      'title',
    ])
  })
})

describe('editor state', () => {
  it('saves, then updates the read model and announces it', async () => {
    let state = editDraft(ready(), 'tagsText', 'PLA\nPLA\nNovo, com vírgula')
    const prepared = prepareSave(state)
    expect(prepared.state.phase).toBe('saving')
    expect(prepared.body).toEqual({
      expectedMetadataRevision: 4,
      tags: ['PLA', 'Novo, com vírgula'],
    })
    // A second submit while pending sends nothing.
    expect(prepareSave(prepared.state).body).toBeNull()
    const updated = item({
      tags: ['PLA', 'Novo, com vírgula'],
      metadataRevision: 5,
    })
    const { fetcher } = fakeFetch({ item: updated })
    const result = await saveItemMetadata(
      fetcher,
      FARM,
      ITEM,
      prepared.body!,
      new AbortController().signal,
    )
    state = applySave(prepared.state, KEY, result)
    expect(state.phase).toBe('ready')
    expect(state.item).toEqual(updated)
    expect(state.draft.tagsText).toBe('PLA\nNovo, com vírgula')
    expect(state.status).toBe('Dados do item salvos.')
    expect(prepareSave(editDraft(state, 'title', 'Outro')).body).toMatchObject({
      expectedMetadataRevision: 5,
    })
  })

  it('does not send invalid or unchanged drafts', () => {
    const invalid = prepareSave(editDraft(ready(), 'title', ' '))
    expect(invalid.body).toBeNull()
    expect(invalid.state.errors.title).toBeTruthy()
    const nul = prepareSave(editDraft(ready(), 'notes', 'a\u0000'))
    expect(nul.body).toBeNull()
    expect(nul.state.errors.notes).toBeTruthy()
    const unchanged = prepareSave(ready())
    expect(unchanged.body).toBeNull()
    expect(unchanged.state.status).toBe('Nenhuma alteração para salvar.')
  })

  it('clears only the tags error when tags are edited', () => {
    let state = editDraft(ready(), 'title', ' ')
    state = editDraft(state, 'tagsText', 'a\tb')
    state = editDraft(state, 'notes', 'n'.repeat(2001))
    const rejected = prepareSave(state).state
    expect(rejected.errors.tags).toBeTruthy()
    expect(rejected.errors.title).toBeTruthy()
    expect(rejected.errors.notes).toBeTruthy()
    const edited = editDraft(rejected, 'tagsText', 'PLA')
    expect(edited.draft.tagsText).toBe('PLA')
    expect(edited.errors).toStrictEqual({
      title: rejected.errors.title,
      notes: rejected.errors.notes,
    })
  })

  it('keeps the draft on 409, never retries, and reload discards it explicitly', async () => {
    const { fetcher, calls } = fakeFetch(httpError(409))
    const prepared = prepareSave(editDraft(ready(), 'notes', 'meu rascunho'))
    const result = await saveItemMetadata(
      fetcher,
      FARM,
      ITEM,
      prepared.body!,
      new AbortController().signal,
    )
    expect(result).toEqual({ kind: 'conflict' })
    expect(calls).toHaveLength(1)
    const conflict = applySave(prepared.state, KEY, result)
    expect(conflict.phase).toBe('conflict')
    expect(conflict.draft.notes).toBe('meu rascunho')
    expect(conflict.alert).toContain('descartado')
    expect(prepareSave(conflict).body).toBeNull()
    const fresh = item({ notes: 'de outra pessoa', metadataRevision: 6 })
    const reloaded = applyLoad(startReload(conflict), KEY, {
      kind: 'ok',
      item: fresh,
    })
    expect(reloaded.phase).toBe('ready')
    expect(reloaded.draft.notes).toBe('de outra pessoa')
    expect(prepareSave(editDraft(reloaded, 'title', 'X')).body).toMatchObject({
      expectedMetadataRevision: 6,
    })
  })

  it('requires a fresh GET after a timeout or unknown PATCH outcome', async () => {
    const timeout = Object.assign(new Error('timeout'), {
      name: 'TimeoutError',
    })
    for (const answer of [timeout, httpError(502), { unexpected: true }]) {
      const { fetcher, calls } = fakeFetch(answer)
      const prepared = prepareSave(editDraft(ready(), 'title', 'Talvez salvo'))
      const result = await saveItemMetadata(
        fetcher,
        FARM,
        ITEM,
        prepared.body!,
        new AbortController().signal,
      )
      expect(result).toEqual({ kind: 'unknown' })
      expect(calls).toHaveLength(1)
      const state = applySave(prepared.state, KEY, result)
      expect(state.phase).toBe('unconfirmed')
      expect(state.draft.title).toBe('Talvez salvo')
      expect(state.alert).toContain('Não foi possível confirmar')
      expect(prepareSave(state).body).toBeNull()
      expect(prepareSave(editDraft(state, 'title', 'Outra')).body).toBeNull()
    }
  })

  it('stops editing on 401/403 without reporting success', async () => {
    for (const [status, kind] of [
      [401, 'unauthorized'],
      [403, 'forbidden'],
    ] as const) {
      const { fetcher } = fakeFetch(httpError(status))
      const prepared = prepareSave(editDraft(ready(), 'title', 'Novo'))
      const result = await saveItemMetadata(
        fetcher,
        FARM,
        ITEM,
        prepared.body!,
        new AbortController().signal,
      )
      expect(result).toEqual({ kind })
      const state = applySave(prepared.state, KEY, result)
      expect(state.phase).toBe('stopped')
      expect(state.status).toBe('')
      expect(state.item?.title).toBe('Vaso espiral')
      expect(prepareSave(state).body).toBeNull()
    }
  })

  it('shows a read-only role the loaded metadata without a write path', async () => {
    // GET is open to every member; the component renders no form without canManage.
    const { fetcher, calls } = fakeFetch({ item: item() })
    const result = await loadItemMetadata(
      fetcher,
      FARM,
      ITEM,
      new AbortController().signal,
    )
    const state = applyLoad(openEditor(KEY), KEY, result)
    expect(state.item?.tags).toEqual(['PLA', 'decoração, sala'])
    expect(calls.every((call) => call.init.method === undefined)).toBe(true)
  })
})

describe('farm and item switching', () => {
  it('aborts and ignores a late answer after switching farm or item', async () => {
    const scope = createRequestScope()
    let release!: (value: unknown) => void
    const slow = new Promise((resolve) => (release = resolve))
    const { fetcher } = fakeFetch(() => slow, { item: item({ id: 'b' }) })
    const first = scope.begin(KEY)
    const pending = loadItemMetadata(fetcher, FARM, ITEM, first.signal)
    const otherKey = metadataKey('farm-b', 'b')
    const second = scope.begin(otherKey)
    expect(first.signal.aborted).toBe(true)
    expect(first.isCurrent()).toBe(false)
    release({ item: item() })
    expect(await pending).toEqual({ kind: 'aborted' })
    let state = openEditor(otherKey)
    // Even an answer that escaped the abort cannot land on another key.
    state = applyLoad(state, KEY, { kind: 'ok', item: item() })
    expect(state.item).toBeNull()
    expect(state.draft.title).toBe('')
    state = applyLoad(
      state,
      otherKey,
      await loadItemMetadata(fetcher, 'farm-b', 'b', second.signal),
    )
    expect(state.item?.id).toBe('b')
  })

  it('never transplants a save result onto a different item', async () => {
    const scope = createRequestScope()
    let release!: (value: unknown) => void
    const slow = new Promise((resolve) => (release = resolve))
    const { fetcher, calls } = fakeFetch(() => slow)
    const prepared = prepareSave(editDraft(ready(), 'title', 'Novo'))
    const ticket = scope.begin(KEY)
    const pending = saveItemMetadata(
      fetcher,
      FARM,
      ITEM,
      prepared.body!,
      ticket.signal,
    )
    // Closing the dialog or switching item cancels the scope.
    scope.cancel()
    expect(ticket.isCurrent()).toBe(false)
    release({ item: item({ title: 'Novo', metadataRevision: 5 }) })
    expect(await pending).toEqual({ kind: 'aborted' })
    expect(calls).toHaveLength(1)
    const other = openEditor(metadataKey(FARM, 'other'))
    const applied = applySave(other, KEY, {
      kind: 'ok',
      item: item({ title: 'Novo', metadataRevision: 5 }),
    })
    expect(applied).toBe(other)
  })
})

describe('tag suggestions', () => {
  const signal = () => new AbortController().signal

  it('asks for a fixed bounded page with a literal prefix, read-only and without retries', async () => {
    const { fetcher, calls } = fakeFetch({ tags: ['50%_off, a'] })
    const result = await loadTagSuggestions(
      fetcher,
      'farm a',
      '50%_off, a',
      signal(),
    )
    expect(result).toEqual({ kind: 'ok', tags: ['50%_off, a'] })
    expect(calls).toHaveLength(1)
    const url = new URL(calls[0]!.url, 'http://x')
    expect(url.pathname).toBe('/api/farms/farm%20a/library/tags')
    expect(url.searchParams.get('prefix')).toBe('50%_off, a')
    expect(url.searchParams.get('limit')).toBe(String(TAG_SUGGESTION_LIMIT))
    expect(TAG_SUGGESTION_LIMIT).toBe(20)
    expect(calls[0]!.url).toContain('prefix=50%25_off%2C+a')
    expect(calls[0]!.init).toMatchObject({ retry: 0 })
    expect(calls[0]!.init.method).toBeUndefined()
    expect(calls[0]!.init.body).toBeUndefined()
    expect(calls[0]!.init.timeout).toBeGreaterThan(0)
  })

  it('validates the response shape and bounds before use', async () => {
    const bad = [
      null,
      { tags: 'PLA' },
      { tags: [1] },
      { tags: [''] },
      { tags: ['y'.repeat(65)] },
      { tags: ['a\u0007b'] },
      { tags: Array.from({ length: 21 }, (_, i) => `t${i}`) },
    ]
    for (const body of bad) {
      const { fetcher } = fakeFetch(body)
      expect(await loadTagSuggestions(fetcher, FARM, 'p', signal())).toEqual({
        kind: 'error',
      })
    }
    // Exactly the limit is accepted; exact duplicates collapse, case stays.
    const max = Array.from({ length: 17 }, (_, i) => `t${i}`)
    const { fetcher } = fakeFetch({ tags: [...max, 'PLA', 'pla', 'PLA'] })
    expect(await loadTagSuggestions(fetcher, FARM, '', signal())).toEqual({
      kind: 'ok',
      tags: [...max, 'PLA', 'pla'],
    })
  })

  it('treats a read failure as optional and cancellation as aborted', async () => {
    const failed = fakeFetch(httpError(503))
    expect(
      await loadTagSuggestions(failed.fetcher, FARM, 'p', signal()),
    ).toEqual({ kind: 'error' })
    const scope = createRequestScope()
    let release!: (value: unknown) => void
    const slow = new Promise((resolve) => (release = resolve))
    const { fetcher } = fakeFetch(() => slow)
    const ticket = scope.begin(tagSuggestionKey(FARM, ITEM, 'p'))
    const pending = loadTagSuggestions(fetcher, FARM, 'p', ticket.signal)
    scope.cancel()
    expect(ticket.signal.aborted).toBe(true)
    release({ tags: ['PLA'] })
    expect(await pending).toEqual({ kind: 'aborted' })
    // An optional failure leaves the editor fully usable.
    const state = editDraft(ready(), 'tagsText', 'PLA\nmanual')
    expect(state.draft.tagsText).toBe('PLA\nmanual')
    expect(prepareSave(state).body).toMatchObject({
      tags: ['PLA', 'manual'],
    })
  })

  it('uses the trimmed last line as prefix and skips impossible prefixes', () => {
    expect(tagSuggestionPrefix('PLA\n  dec ')).toBe('dec')
    expect(tagSuggestionPrefix('PLA\n')).toBe('')
    expect(tagSuggestionPrefix('a\r\nb, c')).toBe('b, c')
    expect(tagSuggestionPrefix('y'.repeat(65))).toBeNull()
    expect(tagSuggestionPrefix('a\tb')).toBeNull()
  })

  it('replaces only the last line, keeping commas, case, title and notes, without writing', () => {
    const start = editDraft(
      editDraft(ready(), 'title', ' Meu título '),
      'tagsText',
      'Pla\ndecoração, sala\n de',
    )
    const key = tagSuggestionKey(FARM, ITEM, 'de')
    const chosen = selectTagSuggestion(start, key, 'Decoração, Sala')
    expect(chosen.draft).toEqual({
      ...start.draft,
      tagsText: 'Pla\ndecoração, sala\nDecoração, Sala',
    })
    expect(chosen.phase).toBe('ready')
    expect(chosen.item).toBe(start.item)
    // Adding to an empty last line.
    const empty = editDraft(ready(), 'tagsText', 'PLA\n')
    expect(
      selectTagSuggestion(empty, tagSuggestionKey(FARM, ITEM, ''), 'PETG').draft
        .tagsText,
    ).toBe('PLA\nPETG')
    // Selection never talks to the server; only an explicit save would.
    expect(prepareSave(chosen).body).toEqual({
      expectedMetadataRevision: 4,
      title: 'Meu título',
      tags: ['Pla', 'decoração, sala', 'Decoração, Sala'],
    })
  })

  it('never adds an exact duplicate, but keeps case variants', () => {
    const state = editDraft(ready(), 'tagsText', 'PLA\ndecoração, sala\n')
    expect(
      usableSuggestions(
        ['PLA', 'pla', 'decoração, sala', 'PETG'],
        state.draft.tagsText,
      ),
    ).toEqual(['pla', 'PETG'])
    const key = tagSuggestionKey(FARM, ITEM, '')
    expect(selectTagSuggestion(state, key, 'PLA')).toBe(state)
    expect(selectTagSuggestion(state, key, 'pla').draft.tagsText).toBe(
      'PLA\ndecoração, sala\npla',
    )
  })

  it('refuses a stale selection after the farm, item or prefix changed', () => {
    const state = editDraft(ready(), 'tagsText', 'PLA\nde')
    const tag = 'decoração'
    expect(
      selectTagSuggestion(state, tagSuggestionKey('farm-b', ITEM, 'de'), tag),
    ).toBe(state)
    expect(
      selectTagSuggestion(state, tagSuggestionKey(FARM, 'other', 'de'), tag),
    ).toBe(state)
    expect(
      selectTagSuggestion(state, tagSuggestionKey(FARM, ITEM, 'd'), tag),
    ).toBe(state)
    const typedMore = editDraft(state, 'tagsText', 'PLA\ndecor')
    expect(
      selectTagSuggestion(typedMore, tagSuggestionKey(FARM, ITEM, 'de'), tag),
    ).toBe(typedMore)
    // Saving or stopped editors are not changed either.
    const saving = prepareSave(state).state
    expect(saving.phase).toBe('saving')
    expect(
      selectTagSuggestion(saving, tagSuggestionKey(FARM, ITEM, 'de'), tag),
    ).toBe(saving)
    const stopped = { ...state, phase: 'stopped' as const }
    expect(
      selectTagSuggestion(stopped, tagSuggestionKey(FARM, ITEM, 'de'), tag),
    ).toBe(stopped)
  })

  it('supersedes an older prefix request so its late answer is not used', async () => {
    const scope = createRequestScope()
    let release!: (value: unknown) => void
    const slow = new Promise((resolve) => (release = resolve))
    const { fetcher, calls } = fakeFetch(() => slow, { tags: ['decoração'] })
    const first = scope.begin(tagSuggestionKey(FARM, ITEM, 'd'))
    const pending = loadTagSuggestions(fetcher, FARM, 'd', first.signal)
    const second = scope.begin(tagSuggestionKey(FARM, ITEM, 'de'))
    expect(first.isCurrent()).toBe(false)
    release({ tags: ['dourado'] })
    expect(await pending).toEqual({ kind: 'aborted' })
    expect(
      await loadTagSuggestions(fetcher, FARM, 'de', second.signal),
    ).toEqual({
      kind: 'ok',
      tags: ['decoração'],
    })
    expect(second.isCurrent()).toBe(true)
    expect(
      calls.map((call) =>
        new URL(call.url, 'http://x').searchParams.get('prefix'),
      ),
    ).toEqual(['d', 'de'])
    expect(calls.every((call) => call.init.method === undefined)).toBe(true)
  })
})
