import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build, type Plugin } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const app = resolve('apps/farm')
const component = join(app, 'app/components/printer-setup/OperationStatus.vue')
const sfc = createRequire(join(app, 'package.json'))('vue/compiler-sfc')
let scratch = ''
let render: (
  stage: string,
  operation: boolean,
  confirmed: boolean,
) => Promise<string>

beforeAll(async () => {
  const vuePlugin: Plugin = {
    name: 'vue-sfc',
    setup(builder) {
      builder.onLoad({ filter: /\.vue$/ }, ({ path }) => {
        const { descriptor, errors } = sfc.parse(readFileSync(path, 'utf8'), {
          filename: path,
        })
        if (errors.length) throw errors[0]
        return {
          contents: sfc.compileScript(descriptor, {
            id: path,
            inlineTemplate: true,
          }).content,
          loader: 'ts',
          resolveDir: join(path, '..'),
        }
      })
    },
  }
  const entry = `
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import Component from ${JSON.stringify(component)}
import { createPrinterSetupState, printerSetupKey } from ${JSON.stringify(join(app, 'app/utils/printer-setup-state.ts'))}
import { printerSetupActionsKey } from ${JSON.stringify(join(app, 'app/utils/printer-setup-actions.ts'))}
export async function render(stage, operation, confirmed) {
  const state = createPrinterSetupState()
  state.kobraStage.value = stage
  state.kobraOperation.value = operation ? { operationId: 'synthetic-operation' } : null
  state.kobraConfirmed.value = confirmed ? { printerKey: 'synthetic-printer', assignmentId: 'synthetic-assignment', receipt: { observed: { device_id: 'synthetic-device' }, phase: 'confirmed' }, committedRevision: 1 } : null
  const app = createSSRApp(Component)
  app.provide(printerSetupKey, state)
  app.provide(printerSetupActionsKey, new Proxy({}, { get: () => () => {} }))
  return renderToString(app)
}`
  const result = await build({
    stdin: { contents: entry, loader: 'ts', resolveDir: app },
    plugins: [vuePlugin],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    nodePaths: [resolve('node_modules')],
    logLevel: 'silent',
  })
  scratch = mkdtempSync(join(tmpdir(), 'setup-operation-'))
  const file = join(scratch, 'bundle.cjs')
  writeFileSync(file, result.outputFiles[0]!.text)
  render = createRequire(file)(file).render
}, 60_000)

afterAll(() => scratch && rmSync(scratch, { recursive: true, force: true }))

const announcement = (html: string) =>
  html
    .match(/<p role="status"[^>]*>([\s\S]*?)<\/p>/)?.[1]
    ?.replace(/<!--[\s\S]*?-->/g, '')
    .trim()

describe('setup operation announcements', () => {
  it('keeps an empty live region ready while pending', async () => {
    const html = await render('committing', true, false)
    expect(html).toContain('aria-live="polite" aria-atomic="true"')
    expect(announcement(html)).toBe('')
  })
  it('does not present an uncertain outcome as success', async () => {
    const html = await render('awaiting-reconcile', true, false)
    expect(announcement(html)).toBe(
      'Estado da operação não confirmado. Consulte o Connector antes de continuar.',
    )
    expect(html).toContain('Consultar e reconciliar operação')
    expect(html).not.toContain('Impressora confirmada e ativa')
  })
  it('announces recovery separately from confirmation', async () => {
    const html = await render('recovery-required', true, false)
    expect(announcement(html)).toBe('Recuperação pendente no Connector.')
    expect(html).toContain('Encerrar operação pendente no Connector')
  })
  it('announces success only with the confirmed receipt', async () => {
    expect(announcement(await render('confirmed', false, true))).toBe(
      'Impressora confirmada e ativa em modo somente leitura.',
    )
    expect(announcement(await render('confirmed', false, false))).toBe('')
    expect(announcement(await render('awaiting-reconcile', false, false))).toBe(
      '',
    )
  })
})
