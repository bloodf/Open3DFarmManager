import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'
import { createSSRApp, type Component } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vitest'
import { toggleRecordingSelection } from '../../../apps/farm/app/utils/orca-timelapse-list/selection'

async function renderPanel(props: Record<string, unknown>) {
  const { outputFiles } = await build({
    entryPoints: [
      resolve('apps/farm/app/components/printer-detail/TimelapsePanel.vue'),
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['vue'],
    write: false,
    plugins: [
      {
        name: 'vue',
        setup(builder) {
          builder.onLoad({ filter: /\.vue$/ }, ({ path }) => {
            const { descriptor } = parse(readFileSync(path, 'utf8'), {
              filename: path,
            })
            return {
              contents: compileScript(descriptor, {
                id: path,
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
  const module: { exports: { default: Component } } = {
    exports: { default: {} },
  }
  new Function('require', 'module', outputFiles[0]!.text)(
    createRequire(import.meta.url),
    module,
  )
  return renderToString(createSSRApp(module.exports.default, props))
}

describe('recording selection', () => {
  it('selects, releases and switches the selected row', () => {
    expect(toggleRecordingSelection(null, 'a.mp4')).toBe('a.mp4')
    expect(toggleRecordingSelection('a.mp4', 'a.mp4')).toBe(null)
    expect(toggleRecordingSelection('a.mp4', 'b.mp4')).toBe('b.mp4')
  })

  it('uses the full recording identity without normalizing names', () => {
    expect(toggleRecordingSelection('A.mp4', 'a.mp4')).toBe('a.mp4')
    expect(toggleRecordingSelection('folder/a.mp4', 'a.mp4')).toBe('a.mp4')
  })
})

describe('recording list states', () => {
  const props = { advertised: true, canCommand: false, canTransfer: false }
  it('distinguishes absent data from an empty list', async () => {
    expect(await renderPanel(props)).toContain(
      'Sem dados de timelapse neste momento.',
    )
    expect(
      await renderPanel({
        ...props,
        files: [],
      }),
    ).toContain('Nenhum timelapse renderizado.')
  })
  it('renders identity as an unpressed selection separate from disabled actions', async () => {
    const html = await renderPanel({ ...props, files: ['folder/a.mp4'] })
    expect(html).toContain('aria-pressed="false"')
    expect(html).toContain('folder/a.mp4')
    expect(html).toContain('aria-label="Reproduzir folder/a.mp4"')
    expect(html.match(/disabled/g)).toHaveLength(4)
  })
})
