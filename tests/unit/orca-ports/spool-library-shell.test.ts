import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { createSSRApp, defineComponent, h, type Component } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'

const require = createRequire(import.meta.url)
const directory = resolve('apps/farm/app/components/spool-library')

async function render(props: Record<string, unknown>) {
  const { outputFiles } = await build({
    stdin: {
      contents: "export { default } from './SpoolLibraryShell.vue'",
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
  const module: { exports: { default?: Component } } = { exports: {} }
  new Function('require', 'module', outputFiles[0]!.text)(require, module)
  const app = createSSRApp(module.exports.default!, {
    section: 'spools',
    title: 'Bobinas',
    description: 'Gerencie suas bobinas.',
    farms: [],
    farmId: '',
    loading: false,
    loadError: '',
    signInRequired: false,
    noFarm: false,
    ...props,
  })
  app.component(
    'NuxtLink',
    defineComponent({
      setup(_props, { slots }) {
        return () => h('a', slots.default?.())
      },
    }),
  )
  return renderToString(app)
}

describe('spool library shell source parity', () => {
  it('names the page and gives loading its own title and context', async () => {
    const html = await render({ loading: true, noFarm: true })
    expect(html).toContain('<h1 title="Bobinas">Bobinas</h1>')
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('aria-labelledby="spool-loading-title"')
    expect(html).toContain('<h2 id="spool-loading-title">Bobinas</h2>')
    expect(html).toContain('Gerencie suas bobinas.')
    expect(html).toContain('Carregando a biblioteca de bobinas…')
    expect(html).not.toContain('Nenhuma farm disponível')
  })

  it('shows the existing actionable empty states after loading', async () => {
    const empty = await render({ noFarm: true })
    expect(empty).toContain('Nenhuma farm disponível')
    expect(empty).toContain('Ir para farms')
    const selection = await render({
      noFarm: true,
      farms: [{ farmId: 'farm-a' }],
    })
    expect(selection).toContain('Selecione uma farm')
    expect(selection).toContain('Escolha uma farm para gerenciar bobinas.')
  })

  it('keeps errors ahead of empty state and announces them', async () => {
    const html = await render({
      loadError: 'Falha ao carregar.',
      noFarm: true,
      signInRequired: true,
    })
    expect(html).toContain('role="alert"')
    expect(html).toContain('Falha ao carregar.')
    expect(html).toContain('Tentar novamente')
    expect(html).toContain('Entrar')
    expect(html).not.toContain('Nenhuma farm disponível')
  })
})
