import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { createSSRApp, type Component } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'

const filename = resolve(
  'apps/farm/app/components/settings/SettingsMessage.vue',
)
const require = createRequire(import.meta.url)

async function render(props: Record<string, unknown>) {
  const { descriptor, errors } = parse(readFileSync(filename, 'utf8'), {
    filename,
  })
  if (errors.length) throw errors[0]
  const script = compileScript(descriptor, {
    id: 'settings-message',
    inlineTemplate: true,
  })
  const { outputFiles } = await build({
    stdin: {
      contents: script.content,
      loader: 'ts',
      resolveDir: resolve('apps/farm/app/components/settings'),
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['vue'],
    write: false,
  })
  const module: { exports: { default?: Component } } = { exports: {} }
  new Function('require', 'module', outputFiles[0]!.text)(require, module)
  return renderToString(createSSRApp(module.exports.default!, props))
}

describe('settings message source parity', () => {
  it.each(['info', 'warn', 'success', 'neutral'])(
    'announces %s politely',
    async (tone) => {
      const html = await render({ message: 'Aguarde.', tone })
      expect(html).toContain(`data-tone="${tone}"`)
      expect(html).toContain('role="status"')
      expect(html).toContain('Aguarde.')
    },
  )
  it('defaults pending text to info without inferring success', async () => {
    const html = await render({ message: 'Salvando…' })
    expect(html).toContain('data-tone="info"')
    expect(html).toContain('role="status"')
  })
  it.each([
    { error: true },
    { tone: 'error' },
    { error: true, tone: 'success' },
  ])('announces errors as alerts: %j', async (props) => {
    const html = await render({ message: 'Não foi possível salvar.', ...props })
    expect(html).toContain('data-tone="error"')
    expect(html).toContain('role="alert"')
  })
  it('keeps an empty focusable live region and escapes message text', async () => {
    const empty = await render({ message: '' })
    expect(empty).toContain('role="status"')
    expect(empty).toContain('tabindex="-1"')
    expect(empty).not.toContain('filled')
    const html = await render({
      message: '<script>falha</script>',
      error: true,
    })
    expect(html).toContain('&lt;script&gt;falha&lt;/script&gt;')
    expect(html).not.toContain('<script>')
  })
})
