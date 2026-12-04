import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { build, type Plugin } from 'esbuild'
import { compileScript, parse } from 'vue/compiler-sfc'
import { describe, expect, it } from 'vitest'

const component = resolve(
  'apps/farm/app/components/settings/SettingsTextField.vue',
)
const vuePlugin: Plugin = {
  name: 'vue-sfc',
  setup(builder) {
    builder.onLoad({ filter: /\.vue$/ }, ({ path }) => {
      const { descriptor, errors } = parse(readFileSync(path, 'utf8'), {
        filename: path,
      })
      if (errors.length) throw errors[0]
      return {
        contents: compileScript(descriptor, { id: path, inlineTemplate: true })
          .content,
        loader: 'ts',
      }
    })
  },
}

async function render(props: Record<string, unknown>) {
  const result = await build({
    stdin: {
      contents: `import { createSSRApp } from 'vue'; import { renderToString } from 'vue/server-renderer'; import Field from ${JSON.stringify(component)}; export const render = (props) => renderToString(createSSRApp(Field, props));`,
      loader: 'ts',
      resolveDir: process.cwd(),
    },
    plugins: [vuePlugin],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
  })
  const module = { exports: {} }
  new Function('module', 'exports', result.outputFiles[0]!.text)(
    module,
    module.exports,
  )
  const exports = module.exports as {
    render: (props: Record<string, unknown>) => Promise<string>
  }
  return exports.render(props)
}

describe('settings field source parity', () => {
  it('associates both hint and announced error with the labelled control', async () => {
    const html = await render({
      id: 'host',
      label: 'Servidor',
      modelValue: '',
      hint: 'Informe o endereço',
      error: 'Endereço inválido',
    })
    expect(html).toContain('for="host"')
    expect(html).toContain('aria-describedby="host-hint host-error"')
    expect(html).toContain('aria-invalid="true"')
    expect(html).toContain(
      'id="host-error" class="error" role="alert">Endereço inválido',
    )
  })
  it('keeps password, disabled and pending attributes on the input without empty descriptions', async () => {
    const html = await render({
      id: 'secret',
      label: 'Senha',
      modelValue: '',
      type: 'password',
      disabled: true,
      'aria-busy': 'true',
    })
    expect(html).toContain('type="password"')
    expect(html).toContain('disabled')
    expect(html).toContain('aria-busy="true"')
    expect(html).not.toContain('aria-describedby')
    expect(html).not.toContain('aria-invalid')
  })
})
