// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { compileScript, parse } from 'vue/compiler-sfc'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vitest'
import { historyOutcomeTone } from '../../apps/farm/app/utils/history-outcome-tone.ts'

const source = (path: string) =>
  readFile(fileURLToPath(new URL(path, import.meta.url)), 'utf8')

/** The tones the shared StatusBadge accepts, with the role it renders. */
const badgeRoles = {
  idle: 'idle',
  paused: 'attention',
  error: 'fault',
  stale: 'offline',
} as const

async function badge(tone: string) {
  const path = fileURLToPath(
    new URL(
      '../../apps/farm/app/components/ui/StatusBadge.vue',
      import.meta.url,
    ),
  )
  const built = await build({
    entryPoints: [path],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    external: ['vue'],
    plugins: [
      {
        name: 'vue',
        setup(builder) {
          builder.onLoad({ filter: /\.vue$/ }, async ({ path }) => {
            const { descriptor, errors } = parse(await readFile(path, 'utf8'), {
              filename: path,
            })
            if (errors.length) throw errors[0]
            return {
              contents: compileScript(descriptor, {
                id: 'test',
                inlineTemplate: true,
              }).content,
              loader: 'ts',
              resolveDir: dirname(path),
            }
          })
        },
      },
    ],
  })
  const module = { exports: {} as { default?: unknown } }
  new Function('require', 'module', 'exports', built.outputFiles[0]!.text)(
    createRequire(import.meta.url),
    module,
    module.exports,
  )
  const component = module.exports.default as never
  return renderToString(
    createSSRApp({
      render: () => h(component, { tone, label: 'Resultado' }),
    }),
  )
}

describe('history outcome tone', () => {
  it('maps every known outcome to its tone', () => {
    expect(historyOutcomeTone('completed')).toBe('idle')
    expect(historyOutcomeTone('cancelled')).toBe('paused')
    expect(historyOutcomeTone('failed')).toBe('error')
  })

  it('reports an outcome the mapping does not name as unknown', () => {
    for (const outcome of [
      'unknown',
      'partial',
      'paused',
      'Completed',
      '',
      ' ',
    ]) {
      expect(historyOutcomeTone(outcome)).toBe('stale')
    }
  })

  it('never reads a name like an object member', () => {
    for (const outcome of [
      'toString',
      'constructor',
      '__proto__',
      'valueOf',
      'hasOwnProperty',
    ]) {
      const tone = historyOutcomeTone(outcome)
      expect(tone).toBe('stale')
      expect(typeof tone).toBe('string')
    }
  })

  it('reports a missing or malformed outcome as unknown', () => {
    for (const outcome of [undefined, null, 7, true, {}, [], Symbol('x')]) {
      expect(historyOutcomeTone(outcome)).toBe('stale')
    }
  })

  it('never claims an unknown outcome finished or failed', () => {
    expect(historyOutcomeTone('toString')).not.toBe(
      historyOutcomeTone('completed'),
    )
    expect(historyOutcomeTone('toString')).not.toBe(
      historyOutcomeTone('failed'),
    )
  })

  it('hands the badge a tone it supports, for every outcome', async () => {
    for (const outcome of [
      'completed',
      'cancelled',
      'failed',
      'unknown',
      'toString',
      undefined,
    ]) {
      const tone = historyOutcomeTone(outcome)
      const html = await badge(tone)
      expect(html).toContain(`badge--${badgeRoles[tone]}`)
      expect(html).not.toContain('badge--undefined')
    }
  })

  it('is the tone the history page gives the badge', async () => {
    const page = await source('../../apps/farm/app/pages/historico.vue')
    expect(page).toContain("from '../utils/history-outcome-tone.ts'")
    expect(page).toContain(':tone="historyOutcomeTone(row.job.outcome)"')
    expect(page).not.toContain('outcomeTone[')
  })
})
