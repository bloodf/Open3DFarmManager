import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CONFIG_EDITOR_MAX_BYTES,
  createConfigEditor,
  createMoonrakerConfigEditor,
} from '../../packages/connector/src/moonraker/control-config-editor.ts'

const path = 'printer.cfg'
const original = Buffer.from('[printer]\nmax_velocity: 100\n')
const updated = Buffer.from('[printer]\nmax_velocity: 120\n')
const oversized = Buffer.alloc(CONFIG_EDITOR_MAX_BYTES + 1, 0x23)
const backupName = `${path}.openfarm-1700000000000.bak`
const sha = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')

const badPaths = [
  '',
  '.cfg',
  '../printer.cfg',
  '..%2fprinter.cfg',
  'sub/printer.cfg',
  'sub\\printer.cfg',
  '/printer.cfg',
  '.hidden.cfg',
  '-flag.cfg',
  'printer.conf',
  'printer.CFG',
  'printer.cfg\n',
  'printer.cfg\0',
  'printer.cfg?root=gcodes',
  'printer cfg.cfg',
  `${'a'.repeat(192)}.cfg`,
]

function memory(files: Record<string, Buffer> = { [path]: original }) {
  const store = new Map(Object.entries(files))
  const calls: string[] = []
  const storage = {
    async list() {
      calls.push('list')
      return [...store.keys()]
    },
    async read(name: string) {
      calls.push(`read ${name}`)
      const bytes = store.get(name)
      if (!bytes) throw Error('missing')
      return bytes
    },
    async write(name: string, content: Uint8Array) {
      calls.push(`write ${name}`)
      store.set(name, Buffer.from(content))
    },
    async remove(name: string) {
      calls.push(`remove ${name}`)
      store.delete(name)
    },
    async isIdle() {
      calls.push('isIdle')
      return true
    },
    async restart() {
      calls.push('restart')
    },
  }
  const mutations = () =>
    calls.filter((call) => /^(write|remove|restart)/.test(call))
  return { store, calls, storage, mutations }
}

function input(content: Uint8Array = updated) {
  return {
    path,
    content,
    sha256: sha(content),
    base_sha256: sha(original),
    authorize: () => true,
    signal: new AbortController().signal,
  }
}

describe('config editor path and body boundaries', () => {
  it('refuses unsafe paths before any storage access', async () => {
    const { storage, calls } = memory()
    const editor = createConfigEditor(storage)
    const signal = new AbortController().signal
    for (const bad of badPaths) {
      await expect(editor.read(bad, signal), bad).rejects.toMatchObject({
        reason: 'invalid',
      })
      await expect(
        editor.write({ ...input(), path: bad }),
        bad,
      ).rejects.toMatchObject({ reason: 'invalid' })
      await expect(
        editor.restore({
          ...input(),
          path: bad,
          backup: `${bad}.openfarm-1700000000000.bak`,
        }),
        bad,
      ).rejects.toMatchObject({ reason: 'invalid' })
    }
    expect(calls).toEqual([])
  })

  it('accepts the longest allowed file name', async () => {
    const longest = `${'a'.repeat(191)}.cfg`
    const { storage, store } = memory({ [longest]: original })
    await createConfigEditor(storage).write({ ...input(), path: longest })
    expect(store.get(longest)).toEqual(updated)
  })

  it('restores only a backup that belongs to the target file', async () => {
    const { storage, calls } = memory()
    const editor = createConfigEditor(storage)
    for (const backup of [
      path,
      'other.cfg',
      'other.cfg.openfarm-1700000000000.bak',
      `../${backupName}`,
      `${path}.openfarm-170000000000.bak`,
      `${path}.openfarm-17000000000000.bak`,
      `${path}.openfarm-1700000000000.bak.cfg`,
      `${path}.openfarm-../secrets.bak`,
    ])
      await expect(
        editor.restore({ ...input(), backup }),
        backup,
      ).rejects.toMatchObject({ reason: 'invalid' })
    expect(calls).toEqual([])
  })

  it('refuses a wrong digest or an oversized body before any storage access', async () => {
    const { storage, calls } = memory()
    const editor = createConfigEditor(storage)
    for (const body of [
      { ...input(), sha256: sha(original) },
      { ...input(), sha256: sha(updated).toUpperCase() },
      input(oversized),
    ])
      await expect(editor.write(body)).rejects.toMatchObject({
        reason: 'invalid',
      })
    expect(calls).toEqual([])
  })

  it('accepts a body of exactly the size limit', async () => {
    const { storage, store } = memory()
    const exact = oversized.subarray(0, CONFIG_EDITOR_MAX_BYTES)
    await createConfigEditor(storage).write(input(exact))
    expect(store.get(path)?.byteLength).toBe(CONFIG_EDITOR_MAX_BYTES)
  })

  it('never writes when the current file or the chosen backup is oversized', async () => {
    const current = memory({ [path]: oversized })
    await expect(
      createConfigEditor(current.storage).write({
        ...input(),
        base_sha256: sha(oversized),
      }),
    ).rejects.toMatchObject({ reason: 'invalid' })
    expect(current.mutations()).toEqual([])

    const backup = memory({ [path]: original, [backupName]: oversized })
    await expect(
      createConfigEditor(backup.storage).restore({
        ...input(),
        backup: backupName,
      }),
    ).rejects.toMatchObject({ reason: 'invalid' })
    expect(backup.mutations()).toEqual([])
  })
})

describe('config editor authorization and restart boundaries', () => {
  it('touches nothing for a session without the write scope', async () => {
    const { storage, calls } = memory({
      [path]: original,
      [backupName]: updated,
    })
    const editor = createConfigEditor(storage)
    const denied = { ...input(), authorize: () => false, restart: true }
    await expect(editor.write(denied)).rejects.toMatchObject({
      reason: 'unauthorized',
    })
    await expect(
      editor.restore({ ...denied, backup: backupName }),
    ).rejects.toMatchObject({ reason: 'unauthorized' })
    expect(calls).toEqual([])
  })

  it('writes nothing when the write guard is denied', async () => {
    const { storage, mutations } = memory()
    await expect(
      createConfigEditor(storage).write({
        ...input(),
        restart: true,
        beforeWrite: () => false,
      }),
    ).rejects.toMatchObject({ reason: 'unauthorized' })
    expect(mutations()).toEqual([])
  })

  it('leaves the config unchanged when the scope is revoked after the backup', async () => {
    const { storage, store, mutations } = memory()
    await expect(
      createConfigEditor(storage).write({
        ...input(),
        restart: true,
        authorize: () => mutations().length === 0,
      }),
    ).rejects.toMatchObject({ reason: 'unauthorized' })
    expect(mutations()).toEqual([expect.stringMatching(/^write .*\.bak$/)])
    expect(store.get(path)).toEqual(original)
  })

  it('does not restart when the scope is revoked after the replacement', async () => {
    const { storage, store, calls } = memory()
    await expect(
      createConfigEditor(storage).write({
        ...input(),
        restart: true,
        authorize: () => !calls.includes(`write ${path}`),
      }),
    ).rejects.toMatchObject({ reason: 'unauthorized' })
    expect(store.get(path)).toEqual(updated)
    expect(calls).not.toContain('restart')
  })

  it('does not restart a printer that started printing during the write', async () => {
    const { storage, store, calls } = memory()
    storage.isIdle = async () => !calls.includes(`write ${path}`)
    await expect(
      createConfigEditor(storage).write({ ...input(), restart: true }),
    ).rejects.toMatchObject({ reason: 'state' })
    expect(store.get(path)).toEqual(updated)
    expect(calls).not.toContain('restart')
  })

  it('refuses a concurrent write and releases the lock after a failure', async () => {
    const { storage, store, calls } = memory()
    const upload = storage.write
    let fail!: (error: Error) => void
    storage.write = () =>
      new Promise<void>((_resolve, reject) => {
        calls.push('write pending')
        fail = reject
      })
    const editor = createConfigEditor(storage)
    const first = editor.write(input())
    await vi.waitFor(() => expect(calls).toContain('write pending'))
    const before = calls.length
    await expect(editor.write(input())).rejects.toMatchObject({
      reason: 'busy',
    })
    expect(calls).toHaveLength(before)
    fail(Error('upload failed'))
    await expect(first).rejects.toThrow('upload failed')

    storage.write = upload
    await editor.write(input())
    expect(store.get(path)).toEqual(updated)
  })
})

describe('Moonraker config requests against a fake fetch', () => {
  const origin = 'http://printer.invalid:7125'
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function fake({
    state = 'standby',
    content = original as Buffer,
    uploadStatus = 200,
  } = {}) {
    const requests: { method: string; url: URL; init: RequestInit }[] = []
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      const method = init.method ?? 'GET'
      requests.push({ method, url, init })
      if (url.pathname === '/printer/objects/query')
        return Response.json({
          result: { status: { print_stats: { state } } },
        })
      if (url.pathname === '/server/files/list')
        return Response.json({
          result: [
            { path, size: content.byteLength },
            { path: 'huge.cfg', size: CONFIG_EDITOR_MAX_BYTES + 1 },
            { path: 'sub/nested.cfg', size: 1 },
            { path: '../outside.cfg', size: 1 },
            { path: backupName, size: 1 },
          ],
        })
      if (url.pathname === '/server/files/upload')
        return new Response('{}', { status: uploadStatus })
      return new Response(Uint8Array.from(content))
    })
    const writes = () =>
      requests
        .filter(({ method }) => method !== 'GET')
        .map(({ method, url }) => `${method} ${url.pathname}`)
    return {
      requests,
      writes,
      editor: createMoonrakerConfigEditor(origin, 'test-key'),
    }
  }

  it('sends no request for an unsafe path or a missing write scope', async () => {
    const { editor, requests } = fake()
    const signal = new AbortController().signal
    for (const bad of badPaths) {
      await expect(editor.read(bad, signal), bad).rejects.toMatchObject({
        reason: 'invalid',
      })
      await expect(
        editor.write({ ...input(), path: bad, restart: true }),
        bad,
      ).rejects.toMatchObject({ reason: 'invalid' })
    }
    await expect(
      editor.write({ ...input(), authorize: () => false, restart: true }),
    ).rejects.toMatchObject({ reason: 'unauthorized' })
    expect(requests).toEqual([])
  })

  it('lists only config files within the name and size limits', async () => {
    const { editor, writes } = fake()
    expect(await editor.list(new AbortController().signal)).toEqual([path])
    expect(writes()).toEqual([])
  })

  it('keeps every request on the printer origin with the key and no redirects', async () => {
    const { editor, requests, writes } = fake()
    await editor.read(path, new AbortController().signal)
    expect(writes()).toEqual([])
    for (const { url, init } of requests) {
      expect(url.origin).toBe(origin)
      expect(init.redirect).toBe('error')
      expect(init.headers).toEqual({ 'X-Api-Key': 'test-key' })
    }
    expect(requests.length).toBeGreaterThan(0)
  })

  it('sends no write or restart unless the printer reports a stopped state', async () => {
    for (const state of ['printing', 'paused', 'error', '', 'Standby']) {
      const { editor, writes } = fake({ state })
      await expect(
        editor.write({ ...input(), restart: true }),
        state,
      ).rejects.toMatchObject({ reason: 'state' })
      expect(writes(), state).toEqual([])
    }
  })

  it('sends no write for a stale base or an oversized current file', async () => {
    const stale = fake({ content: updated })
    await expect(
      stale.editor.write({ ...input(), restart: true }),
    ).rejects.toMatchObject({ reason: 'base-mismatch' })
    expect(stale.writes()).toEqual([])

    const large = fake({ content: oversized })
    await expect(
      large.editor.write({
        ...input(),
        base_sha256: sha(oversized),
        restart: true,
      }),
    ).rejects.toMatchObject({ reason: 'invalid' })
    expect(large.writes()).toEqual([])
  })

  it('does not retry a refused upload or go on to restart', async () => {
    const { editor, writes } = fake({ uploadStatus: 403 })
    await expect(editor.write({ ...input(), restart: true })).rejects.toThrow(
      'Moonraker configuration request failed (403)',
    )
    expect(writes()).toEqual(['POST /server/files/upload'])
  })
})
