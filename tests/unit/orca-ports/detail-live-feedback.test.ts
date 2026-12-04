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

describe('detail live feedback', () => {
  it('passes synthetic names and unknown readings to the output panel', async () => {
    const html = await render({
      capabilities: ['outputs'],
      outputs: {
        advertised: { fan: true, led: true, pin: true },
        canCommand: false,
        fans: ['ventilador_sintetico'],
        pins: ['saida_sintetica'],
        readings: { fan: { ventilador_sintetico: { current: 42 } } },
      },
    })
    expect(html).toContain('ventilador_sintetico')
    expect(html).toContain('saida_sintetica')
    expect(html).toContain('Medido: — %')
    expect(html).toContain('Solicitado: — %')
  })

  it('passes command feedback and escapes console responses', async () => {
    const html = await render({
      capabilities: ['console'],
      gcodeConsole: {
        advertised: true,
        canCommand: false,
        printerKey: 'synthetic',
        feedback: 'Resultado desconhecido. Verifique a impressora.',
        responses: [{ seq: 1, lines: ['<script>alert(1)</script>'] }],
      },
    })
    expect(html).toContain('Resultado desconhecido. Verifique a impressora.')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).not.toContain('<script>alert(1)</script>')
  })
})
