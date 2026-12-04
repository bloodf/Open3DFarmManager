import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { createSSRApp, type Component } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'

const require = createRequire(import.meta.url)

async function render(props: Record<string, unknown>) {
  const { outputFiles } = await build({
    entryPoints: [
      resolve(
        'apps/farm/app/components/printer-detail/PrinterDetailDashboard.vue',
      ),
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
            const { descriptor, errors } = parse(readFileSync(path, 'utf8'), {
              filename: path,
            })
            if (errors.length) throw errors[0]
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
  new Function('require', 'module', outputFiles[0]!.text)(require, module)
  return renderToString(
    createSSRApp(module.exports.default, {
      name: 'Simulada',
      stateLabel: 'Parada',
      stateTone: 'idle',
      connectorLabel: 'Teste',
      live: false,
      heaters: [],
      history: {},
      canCommand: false,
      canEmergencyStop: false,
      ...props,
    }),
  )
}

describe('detail dashboard disclosure and empty state', () => {
  it('shows the empty dashboard and a closed native disclosure for unavailable sections', async () => {
    const html = await render({ supportedOnly: true, capabilities: [] })
    expect(html).toContain('Nenhum painel disponível neste momento.')
    expect(html).toMatch(
      /<details><summary><h2 id="unavailable-title" class="printer-detail__disclosure-title">\s*Recursos indisponíveis \(\d+\)\s*<\/h2><\/summary>/,
    )
    expect(html).not.toContain('<details open')
  })

  it('does not call a supported heater panel empty', async () => {
    const html = await render({
      supportedOnly: true,
      capabilities: ['heaters'],
    })
    expect(html).not.toContain('Nenhum painel disponível neste momento.')
    expect(html).toContain('Aquecedores')
  })

  it('keeps unsupported explanations visible in the main panel when requested', async () => {
    const html = await render({
      supportedOnly: false,
      capabilities: [],
      reasons: { heaters: 'Sem aquecedores' },
    })
    expect(html).toContain('Sem aquecedores')
    expect(html).not.toContain('Nenhum painel disponível neste momento.')
  })
})
