import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { compileScript, parse } from 'vue/compiler-sfc'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { expect, test } from 'vitest'
import {
  writeDialogDescription,
  buildFilamentSlotArgs,
} from '../../../apps/farm/app/utils/farm-control-extended.ts'

async function component(path: string) {
  const result = await build({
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
  const module = { exports: {} as { default?: any } }
  new Function('require', 'module', 'exports', result.outputFiles[0]!.text)(
    createRequire(import.meta.url),
    module,
    module.exports,
  )
  return module.exports.default
}

const keys = { kind: 'available', selected: 'key', choices: [] } as const
function row(state = 'idle') {
  return {
    assignment: {
      assignmentId: 'a',
      printerKey: 'p',
      status: 'active',
      connectorStatus: 'approved',
    },
    connection: 'authenticated',
    observation: {
      historical: false,
      received: { wall: Date.now(), mono: performance.now() },
      state: {
        state,
        controls: ['set_temperature', 'set_tool_temperature'],
        toolHeaters: [
          { tool: 0, maxC: 200 },
          { tool: 1, maxC: 250 },
        ],
      },
    },
  } as any
}

async function renderControls(options: { pending: boolean; enabled: boolean }) {
  const Comp = await component(
    'apps/farm/app/components/FarmExtendedControls.vue',
  )
  return renderToString(
    createSSRApp({
      render: () =>
        h(Comp, {
          row: row(),
          keys,
          controlEnabled: options.enabled,
          commandInFlight: options.pending,
          now: { wall: Date.now(), mono: performance.now() },
        }),
    }),
  )
}

test('pending controls announce progress and disable actions', async () => {
  const html = await renderControls({ pending: true, enabled: true })
  expect(html).toContain('Enviando o comando…')
  expect(html).toContain('aria-busy="true"')
  expect(html).toMatch(/<button[^>]*disabled/)
})

test('unavailable controls retain the specific refusal reason', async () => {
  const html = await renderControls({ pending: false, enabled: false })
  expect(html).toContain(
    'Comando indisponível. O controle seguro não está habilitado.',
  )
  expect(html).not.toContain('Enviando o comando…')
  expect(html).toContain('aria-busy="false"')
})

test('confirmation describes the proposed change and no automatic retry', () => {
  const args = buildFilamentSlotArgs('1', 'PLA', '#aabbcc')
  expect(args).toEqual({ tray: 1, material: 'PLA', color: '#AABBCC' })
  expect(writeDialogDescription('set_filament_slot', args!)).toBe(
    'Registrar no compartimento 2: material PLA, cor #AABBCC. Nenhum filamento será movido. O comando não será repetido automaticamente.',
  )
  expect(buildFilamentSlotArgs('', 'PLA', '#aabbcc')).toBeUndefined()
})
