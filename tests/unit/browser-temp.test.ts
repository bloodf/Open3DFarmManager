import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { socketSafeTemp } from '../helpers/browser.ts'

test.skipIf(process.platform !== 'linux')(
  'browser socket aliases stay inside the task directory even with a long temp path',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'browser-temp-'))
    const directory = join(root, 'x'.repeat(100))
    await mkdir(directory)
    const temp = socketSafeTemp({ env: { TMPDIR: directory } })
    const server = createServer()
    try {
      const alias = String(temp.options.env?.TMPDIR)
      expect(await realpath(alias)).toBe(await realpath(directory))
      const socket = join(alias, 'SingletonSocket')
      expect(Buffer.byteLength(socket)).toBeLessThan(108)
      server.listen(socket)
      await once(server, 'listening')
      expect((await stat(join(directory, 'SingletonSocket'))).isSocket()).toBe(
        true,
      )
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      )
      temp.close()
      temp.close()
      await expect(stat(alias)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      if (server.listening)
        await new Promise<void>((resolve) => server.close(() => resolve()))
      temp.close()
      await rm(root, { recursive: true })
    }
  },
)
