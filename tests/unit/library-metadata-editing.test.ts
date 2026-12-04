import type { Sql } from 'postgres'
import { describe, expect, it } from 'vitest'
import {
  PostgresLibrary,
  type LibraryItemMetadata,
} from '../../apps/farm/server/utils/library/store.ts'
import {
  applyLoad,
  applySave,
  editDraft,
  metadataKey,
  openEditor,
  prepareSave,
} from '../../apps/farm/app/utils/library-item-metadata.ts'

const farmId = '11111111-1111-4111-8111-111111111111'
const itemId = '22222222-2222-4222-8222-222222222222'
const authority = {
  farmId,
  itemId,
  sessionRecordId: 'session_1',
  policy: { idleTimeoutMs: 100 },
}

/** Runs the production store without a database. SQL locking/rollback remains integration proof. */
function fixture(role: string, location: 'server' | 'connector') {
  let item: LibraryItemMetadata = {
    id: itemId,
    title: 'Vaso',
    tags: ['PLA'],
    notes: 'Original',
    metadataRevision: 0,
    archived: false,
    createdAt: 900,
  }
  const audits: unknown[][] = []
  const statements: string[] = []
  const version = {
    itemId,
    storageLocation: location,
    sha256: 'a'.repeat(64),
    sizeBytes: 123,
    metadata: { printerModel: 'Simulador', layerHeight: 0.2 },
    bytes: new Uint8Array([71, 49, 10]),
  }
  // Any access to version/blob storage is rejected, including Connector mode.
  const tx = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join('?')
    statements.push(query)
    if (/farm\.library_(versions|blobs|settings)/.test(query))
      throw new Error('Metadata editing must not access version storage')
    if (query.includes('FROM farm.session_accounts'))
      return [{ id: 'account_1', sessionVersion: 1, disabled: false }]
    if (query.includes('FROM farm.account_sessions'))
      return [
        {
          id: 'session_1',
          accountId: 'account_1',
          accountVersion: 1,
          createdAt: 1000,
          lastSeenAt: 1000,
          absoluteExpiresAt: 10000,
          revokedAt: null,
        },
      ]
    if (query.includes('FROM farm.memberships'))
      return [{ role, revoked_at: null }]
    if (query.includes('FROM farm.library_items'))
      return values.includes(farmId) && values.includes(itemId)
        ? [{ ...item }]
        : []
    if (query.includes('UPDATE farm.library_items')) {
      const [title, tags, notes] = values
      if (
        typeof title !== 'string' ||
        !Array.isArray(tags) ||
        typeof notes !== 'string'
      )
        throw new Error('Invalid item update')
      item = {
        ...item,
        title,
        tags,
        notes,
        metadataRevision: item.metadataRevision + 1,
      }
      return [{ ...item }]
    }
    if (query.includes('INSERT INTO farm.library_item_metadata_audit'))
      audits.push(values)
    return []
  }
  // The only mocked boundary is the postgres driver's tagged-template/transaction API.
  const sql = {
    begin: async (run: (transaction: typeof tx) => Promise<unknown>) => run(tx),
  } as unknown as Sql
  const store = new PostgresLibrary(sql, () => 1050)
  return {
    store,
    audits,
    statements,
    version: () => structuredClone(version),
    current: () => structuredClone(item),
  }
}

describe('library metadata editing acceptance', () => {
  it.each(['server', 'connector'] as const)(
    'saves a detail draft beside a %s version without accessing storage',
    async (mode) => {
      const f = fixture('owner', mode)
      const before = f.current()
      const versionBefore = f.version()
      const key = metadataKey(farmId, itemId)
      let state = applyLoad(openEditor(key), key, { kind: 'ok', item: before })
      state = editDraft(state, 'title', '  Vaso novo  ')
      state = editDraft(state, 'tagsText', ' PLA \nPLA\n decoração, sala \n')
      state = editDraft(state, 'notes', '  Manter espaços\n')
      const prepared = prepareSave(state)
      expect(prepared.body).toEqual({
        expectedMetadataRevision: 0,
        title: 'Vaso novo',
        tags: ['PLA', 'decoração, sala'],
        notes: '  Manter espaços\n',
      })
      if (!prepared.body) throw new Error('Expected an editable draft')
      const input = {
        ...authority,
        metadata: prepared.body,
        accountId: 'forged',
      }
      const result = await f.store.updateItemMetadata(input)
      expect(result).toEqual({
        ok: true,
        item: {
          ...before,
          title: 'Vaso novo',
          tags: ['PLA', 'decoração, sala'],
          notes: '  Manter espaços\n',
          metadataRevision: 1,
        },
      })
      if (!result.ok) throw new Error('Expected saved metadata')
      expect(
        applySave(prepared.state, key, { kind: 'ok', item: result.item })
          .status,
      ).toBe('Dados do item salvos.')
      expect(f.audits).toEqual([
        [farmId, itemId, 'account_1', 0, 1, ['title', 'tags', 'notes'], 1050],
      ])
      expect(f.current().createdAt).toBe(900)
      expect(f.version()).toEqual(versionBefore)
      expect(
        f.statements.some((query) =>
          /farm\.library_(versions|blobs|settings)/.test(query),
        ),
      ).toBe(false)
    },
  )

  it.each(['owner', 'admin'])('allows %s to edit', async (role) => {
    const f = fixture(role, 'connector')
    expect(
      await f.store.updateItemMetadata({
        ...authority,
        metadata: { expectedMetadataRevision: 0, title: 'Novo' },
      }),
    ).toMatchObject({ ok: true, item: { title: 'Novo', metadataRevision: 1 } })
  })

  it.each(['operator', 'viewer'])(
    'denies %s without changing or auditing the item',
    async (role) => {
      const f = fixture(role, 'server')
      const before = f.current()
      expect(
        await f.store.updateItemMetadata({
          ...authority,
          metadata: { expectedMetadataRevision: 0, title: 'Negado' },
        }),
      ).toEqual({ ok: false, reason: 'denied' })
      expect(f.current()).toEqual(before)
      expect(f.audits).toEqual([])
    },
  )

  it('rejects the losing draft from the same revision instead of overwriting the winner', async () => {
    const f = fixture('admin', 'connector')
    const first = await f.store.updateItemMetadata({
      ...authority,
      metadata: { expectedMetadataRevision: 0, notes: 'Primeiro' },
    })
    const second = await f.store.updateItemMetadata({
      ...authority,
      metadata: { expectedMetadataRevision: 0, notes: 'Segundo' },
    })
    expect(first).toMatchObject({
      ok: true,
      item: { notes: 'Primeiro', metadataRevision: 1 },
    })
    expect(second).toEqual({ ok: false, reason: 'stale-revision' })
    expect(f.current().notes).toBe('Primeiro')
    expect(f.audits).toHaveLength(1)
  })

  it('enforces the normalized per-item tag limit and conceals another farm item', async () => {
    const f = fixture('owner', 'server')
    const tags = Array.from({ length: 33 }, (_, i) => `tag-${i}`)
    expect(
      await f.store.updateItemMetadata({
        ...authority,
        metadata: { expectedMetadataRevision: 0, tags },
      }),
    ).toEqual({ ok: false, reason: 'invalid-input' })
    expect(
      await f.store.updateItemMetadata({
        ...authority,
        farmId: '33333333-3333-4333-8333-333333333333',
        metadata: { expectedMetadataRevision: 0, title: 'Outro' },
      }),
    ).toEqual({ ok: false, reason: 'not-found' })
    expect(f.current().metadataRevision).toBe(0)
    expect(f.audits).toEqual([])
  })
})
