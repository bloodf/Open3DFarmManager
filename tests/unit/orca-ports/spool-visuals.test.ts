import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { createSSRApp, type Component } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'

const directory = resolve('apps/farm/app/components/spool-art')
const require = createRequire(import.meta.url)

// Compiles a single-file component (script and template only) and renders it
// on the server, resolving sibling .vue imports the same way.
async function render(name: string, props: Record<string, unknown>) {
  const { outputFiles } = await build({
    stdin: {
      contents: `export { default } from './${name}.vue'`,
      resolveDir: directory,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['vue'],
    write: false,
    plugins: [
      {
        name: 'sfc',
        setup(b) {
          b.onLoad({ filter: /\.vue$/ }, ({ path }) => {
            const { descriptor, errors } = parse(readFileSync(path, 'utf8'), {
              filename: path,
            })
            if (errors.length) throw errors[0]
            const script = compileScript(descriptor, {
              id: path,
              inlineTemplate: true,
            })
            return {
              contents: script.content,
              loader: 'ts',
              resolveDir: dirname(path),
            }
          })
        },
      },
    ],
  })
  const module: { exports: { default?: Component } } = { exports: {} }
  new Function('require', 'module', outputFiles[0]!.text)(require, module)
  return renderToString(createSSRApp(module.exports.default!, props))
}

describe('pinned spool visual parity', () => {
  it('selects the source reel levels and distinguishes unknown from empty', async () => {
    for (const [fraction, level] of [
      [1, 1],
      [0.7, 3],
      [0.01, 7],
      [0, 8],
    ] as const) {
      const html = await render('FarmSpool', { fraction, color: '#202020' })
      expect(html).toContain(`data-level="${level}"`)
      expect(html.includes('data-dark="true"')).toBe(level !== 8)
    }
    const unknown = await render('FarmSpool', {})
    expect(unknown).toContain('data-level="1"')
    expect(unknown).toContain('desconhecido')
  })

  it('renders named meters and distinct populated and empty slots', async () => {
    const level = await render('FarmLevel', {
      fraction: 1,
      label: 'Filamento restante',
    })
    expect(level).toContain('aria-valuenow="100"')
    expect(level).toContain('aria-label="Filamento restante"')
    const empty = await render('FarmSlot', { label: 'A1' })
    const filled = await render('FarmSlot', {
      label: 'A2',
      material: 'PLA',
      printerPercent: 50,
    })
    expect(empty).toContain('Slot vazio')
    expect(empty).not.toContain('role="meter"')
    expect(filled).toContain('A2')
    expect(filled).toContain('aria-valuenow="50"')
  })
})
