import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { createSSRApp, createRenderer, nextTick, type Component } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'
import {
  ReplayAttemptRef,
  ReplayRecoveryReply,
} from '../../packages/farm-protocol/src/replay-recovery.ts'
const directory = resolve('apps/farm/app/components/library')
const require = createRequire(import.meta.url)

// Compiles a single-file component (script and template only) and renders it
// on the server, resolving sibling .vue imports the same way.
async function load(name: string) {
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
  return module.exports.default!
}

async function render(name: string, props: Record<string, unknown>) {
  return renderToString(createSSRApp(await load(name), props))
}

type Host = {
  tag: string
  props: Record<string, unknown>
  children: Host[]
  addEventListener: (event: string, handler: unknown) => void
}
const host = (tag: string): Host => ({
  tag,
  props: {},
  children: [],
  addEventListener() {},
})
async function interactive(overrides: Record<string, unknown> = {}) {
  const renderer = createRenderer<Host, Host>({
    createElement: host,
    createText: () => host('#text'),
    createComment: () => host('#comment'),
    insert(child, parent) {
      parent.children.push(child)
    },
    remove() {},
    setText() {},
    setElementText() {},
    parentNode: () => null,
    nextSibling: () => null,
    patchProp(node, key, _old, value) {
      node.props[key] = value
    },
  })
  const events: unknown[] = []
  const root = host('root')
  const app = renderer.createApp(await load('ReplayAttemptRecovery'), {
    ...base,
    state: { kind: 'idle' },
    inspectionEligible: true,
    onRead: (value: unknown) => events.push(['read', value]),
    onInspect: (value: unknown) => events.push(['inspect', value]),
    onCancel: () => events.push(['cancel']),
    ...overrides,
  })
  app.mount(root)
  const nodes = (node: Host): Host[] => [node, ...node.children.flatMap(nodes)]
  const buttons = nodes(root).filter((node) => node.tag === 'button')
  const input = nodes(root).find((node) => node.tag === 'input')!
  function click(index: number) {
    const handler = buttons[index]!.props.onClick
    if (typeof handler !== 'function') throw new Error('Missing click handler')
    handler()
  }
  async function check() {
    const handler = input.props['onUpdate:modelValue']
    if (typeof handler !== 'function')
      throw new Error('Missing declaration handler')
    handler(true)
    await nextTick()
  }
  return { events, click, check, buttons, app }
}

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const attempt = ReplayAttemptRef.parse({
  command_origin: 'browser-v2',
  cmd_id: '11111111-1111-4111-8111-111111111111',
  farm_id: '11111111-1111-4111-8111-111111111111',
  agent_id: '22222222-2222-4222-8222-222222222222',
  assignment_id: '33333333-3333-4333-8333-333333333333',
  account_id: 'account-a',
  key_id: '44444444-4444-4444-8444-444444444444',
  browser_thumbprint: 'A'.repeat(43),
  origin: 'https://farm.example',
  printer_key: 'printer-a',
  action: 'start_library_print',
  command_wire_sha256: 'a'.repeat(64),
})
const base = {
  attempt,
  context: { printer: 'Voron', file: '<vaso>.gcode', version: 'v1', plate: 2 },
  readAvailable: true,
  inspectionEligible: false,
  busy: false,
}
const correlation = {
  v: 1,
  request_id: attempt.cmd_id,
  transport_id: attempt.cmd_id,
  seq: 1,
  attempt,
}
const receipt = {
  inspection_id: attempt.cmd_id,
  attempt,
  inspected_at: 30,
  declaration: 'printer-checked',
  original_outcome: 'outcome-unknown',
  hold: 'released',
}
const readReply = (outcome: string, inspection: unknown = null) =>
  ReplayRecoveryReply.parse({
    ...correlation,
    t: 'control.recovery-result',
    result: {
      status: 'evidence',
      evidence: { outcome, claimed_at: 10, finished_at: 20 },
      inspection,
    },
  })
const view = (props: Record<string, unknown>) =>
  render('ReplayAttemptRecovery', { ...base, ...props })

describe('unmounted recovery presentation', () => {
  it.each(['idle', 'loading', 'refused', 'error'])(
    'keeps the original unknown in %s state',
    async (kind) => {
      const html = await view({ state: { kind } })
      expect(text(html)).toContain('Resultado original desconhecido')
      expect(html).toContain('&lt;vaso&gt;.gcode')
      expect(text(html)).toContain('Placa 2')
      expect(text(html)).not.toContain(attempt.command_wire_sha256)
      expect(text(html)).not.toContain(attempt.account_id)
      expect(text(html)).not.toContain(attempt.origin)
      expect(html).not.toContain('type="checkbox"')
      if (kind === 'loading') expect(html).toContain('aria-busy="true"')
      if (kind === 'error') expect(html).toContain('role="alert"')
      if (kind === 'refused')
        expect(text(html)).toContain('indisponível ou recusada')
    },
  )
  it.each([
    ['not-sent', 'o comando não foi enviado'],
    ['applied', 'o comando foi aplicado'],
    ['outcome-unknown', 'também informa resultado desconhecido'],
  ])(
    'separates %s evidence from the immutable original',
    async (outcome, expected) => {
      const html = await view({
        state: { kind: 'reply', reply: readReply(outcome!) },
      })
      expect(text(html)).toContain('Resultado original desconhecido')
      expect(text(html)).toContain(expected)
      expect(html).toContain('aria-label="Evidência consultada"')
      expect(text(html)).not.toContain('Inspeção registrada')
      if (outcome === 'applied')
        expect(text(html)).toContain('não confirma o resultado da impressão')
    },
  )
  it('shows committed receipts separately on both reply kinds without granting send permission', async () => {
    const inspected = ReplayRecoveryReply.parse({
      ...correlation,
      t: 'control.recovery-inspection-result',
      inspection_id: receipt.inspection_id,
      result: { status: 'recorded', receipt },
    })
    for (const reply of [inspected, readReply('outcome-unknown', receipt)]) {
      const html = await view({
        state: { kind: 'reply', reply },
        inspectionEligible: true,
      })
      expect(text(html)).toContain('Resultado original desconhecido')
      expect(text(html)).toContain('Inspeção registrada')
      expect(text(html)).toContain(
        'não autoriza um novo envio nem confirma que a impressão começou ou terminou',
      )
      expect(html).not.toContain('type="checkbox"')
    }
  })
  it.each(['control.recovery-result', 'control.recovery-inspection-result'])(
    'renders unavailable %s without hiding original or enabling inspection',
    async (t) => {
      const reply = ReplayRecoveryReply.parse({
        ...correlation,
        t,
        ...(t === 'control.recovery-inspection-result'
          ? { inspection_id: receipt.inspection_id }
          : {}),
        result: { status: 'unavailable' },
      })
      const html = await view({
        state: { kind: 'reply', reply },
        inspectionEligible: true,
      })
      expect(text(html)).toContain('Resultado original desconhecido')
      expect(text(html)).toContain('indisponível ou recusada')
      expect(html).toMatch(/<fieldset[^>]*disabled/)
    },
  )
  it('requires a visible explicit declaration and separate action; busy/unavailable reads are disabled', async () => {
    const html = await view({
      state: { kind: 'idle' },
      inspectionEligible: true,
      busy: true,
      readAvailable: false,
    })
    expect(html).toContain('type="checkbox"')
    expect(html).toMatch(
      /<label for="[^"]+">Declaro que conferi a impressora pessoalmente/,
    )
    expect(html).toMatch(/<fieldset[^>]*disabled/)
    expect(html).toMatch(
      /<button[^>]*disabled[^>]*><!--\[-->Consultar registro/,
    )
    expect(html).toMatch(
      /<button[^>]*disabled[^>]*><!--\[-->Solicitar registro/,
    )
    expect(text(html)).toContain('Cancelar verificação')
  })
})

describe('explicit recovery intents', () => {
  it('emits nothing on mount, requires declaration, and never releases locally', async () => {
    const ui = await interactive()
    try {
      expect(ui.events).toEqual([])
      ui.click(1)
      expect(ui.events).toEqual([])
      ui.click(0)
      expect(ui.events).toEqual([['read', attempt]])
      await ui.check()
      ui.click(1)
      expect(ui.events).toEqual([
        ['read', attempt],
        ['inspect', { attempt, declaration: 'printer-checked' }],
      ])
      expect(ui.buttons[1]!.props.disabled).toBe(false)
      ui.click(2)
      expect(ui.events.at(-1)).toEqual(['cancel'])
    } finally {
      ui.app.unmount()
    }
  })
  it.each([
    { busy: true },
    { state: { kind: 'loading' } },
    { state: { kind: 'refused' }, readAvailable: false },
  ])('guards handlers as well as disabled controls: %j', async (overrides) => {
    const ui = await interactive(overrides)
    try {
      await ui.check()
      ui.click(0)
      ui.click(1)
      expect(ui.events).toEqual([])
      ui.click(2)
      expect(ui.events).toEqual([['cancel']])
    } finally {
      ui.app.unmount()
    }
  })
})
