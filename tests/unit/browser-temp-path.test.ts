// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { browserOptions } from '../helpers/browser.ts'

describe('browser temporary directory', () => {
  it('keeps the same directory when shortening an absolute TMPDIR', () => {
    const directory = tmpdir()
    const options = browserOptions({
      env: { ...process.env, TMPDIR: directory },
    })
    expect(realpathSync(options.env.TMPDIR ?? '')).toBe(realpathSync(directory))
    if (process.platform === 'linux') {
      const child = spawnSync(
        process.execPath,
        [
          '-e',
          "process.stdout.write(require('node:fs').realpathSync(process.env.TMPDIR))",
        ],
        { env: options.env, encoding: 'utf8' },
      )
      expect(child.status).toBe(0)
      expect(child.stdout).toBe(realpathSync(directory))
      if (directory.length > 60)
        expect(options.env.TMPDIR).toMatch(/^\/proc\/\d+\/fd\/\d+$/)
      expect((options.env.TMPDIR ?? '').length).toBeLessThanOrEqual(
        directory.length,
      )
    }
  })
})
