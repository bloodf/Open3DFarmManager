import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h, type Component } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'

const filename = resolve('apps/farm/app/components/settings/SettingsPanel.vue')
const require = createRequire(import.meta.url)

async function renderPanel(
  props: Record<string, unknown>,
  slots: Record<string, () => ReturnType<typeof h>> = {},
) {
  const { descriptor, errors } = parse(readFileSync(filename, 'utf8'), {
    filename,
  })
  if (errors.length) throw errors[0]
  const script = compileScript(descriptor, {
    id: 'settings-panel',
    inlineTemplate: true,
  })
  const { outputFiles } = await build({
    stdin: { contents: script.content, loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['vue'],
    write: false,
  })
  const module: { exports: { default?: Component } } = { exports: {} }
  new Function('require', 'module', outputFiles[0]!.text)(require, module)
  return renderToString(
    createSSRApp({
      render: () => h(module.exports.default!, props, slots),
    }),
  )
}

describe('settings panel source parity', () => {
  it('groups a heading, description and rows in a named section', async () => {
    const html = await renderPanel(
      { headingId: 'rede-heading', title: 'Rede', busy: true },
      {
        description: () => h('span', 'Ajustes de conexão'),
        default: () => h('div', 'Endereço'),
      },
    )
    expect(html).toContain('aria-labelledby="rede-heading"')
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('<h2 id="rede-heading">Rede</h2>')
    expect(html).toContain(
      '<p class="description"><!--[--><span>Ajustes de conexão</span><!--]--></p>',
    )
    expect(html).toContain('<div>Endereço</div>')
  })

  it('omits an absent description and preserves native disclosure content', async () => {
    const html = await renderPanel(
      { headingId: 'avancado-heading', title: 'Avançado' },
      {
        default: () =>
          h('details', [
            h('summary', 'Mostrar opções'),
            h('p', 'Opções adicionais'),
          ]),
      },
    )
    expect(html).toContain('<h2 id="avancado-heading">Avançado</h2>')
    expect(html).not.toContain('class="description"')
    expect(html).toContain('aria-busy="false"')
    expect(html).toContain(
      '<details><summary>Mostrar opções</summary><p>Opções adicionais</p></details>',
    )
  })
})
