// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  createSSRApp,
  effectScope,
  isVNode,
  reactive,
  type Component,
  type VNode,
} from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'

const require = createRequire(import.meta.url)
const file = resolve('apps/farm/app/components/spool/ExpandedSpoolPicker.vue')
type Props = Record<string, unknown>
let component: Component & {
  setup: (
    props: Props,
    context: { expose: () => void; emit: (...args: unknown[]) => void },
  ) => (context: object, cache: unknown[]) => VNode
}
beforeAll(async () => {
  const { outputFiles } = await build({
    stdin: {
      contents: `export { default } from ${JSON.stringify(file)}`,
      resolveDir: dirname(file),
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
  const module: { exports: { default: typeof component } } = {
    exports: { default: component },
  }
  new Function('require', 'module', outputFiles[0]!.text)(require, module)
  component = module.exports.default
})
const row = (spoolId = 1) => ({
  spoolId,
  name: `Bobina ${spoolId}`,
  material: 'PLA',
  colorHex: null,
  remainingGrams: null,
  location: null,
  archived: false,
})
function props(overrides: Props = {}): Props {
  return {
    eligible: true,
    generation: 1,
    status: 'ready',
    hasPrevious: true,
    page: {
      generation: 1,
      result: {
        kind: 'page',
        observedFrom: 1,
        observedTo: 2,
        rows: [row(), row(2)],
        nextCursor: 'a'.repeat(43),
      },
    },
    ...overrides,
  }
}
async function html(input: Props) {
  return renderToString(createSSRApp(component, input))
}
function nodes(node: VNode): VNode[] {
  return [
    node,
    ...(Array.isArray(node.children)
      ? node.children.flatMap((child) => (isVNode(child) ? nodes(child) : []))
      : []),
  ]
}
function handler(node: VNode | undefined, key: string, value?: unknown) {
  const callback: unknown = node?.props?.[key]
  if (typeof callback !== 'function') throw Error(`Missing ${key}`)
  callback(value)
}
function harness(input: Props) {
  const scope = effectScope()
  const state = reactive(input)
  const events: unknown[][] = []
  const renderComponent = scope.run(() =>
    component.setup(state, {
      expose() {},
      emit: (...args) => events.push(args),
    }),
  )!
  const cache: unknown[] = []
  const render = () => renderComponent({}, cache)
  const buttons = () =>
    nodes(render()).filter(
      (node) => typeof node.type === 'object' && node.props?.onClick,
    )
  return { state, events, render, buttons, stop: () => scope.stop() }
}

describe('expanded spool picker presentation only', () => {
  it('renders only existing summary facts and no fabricated weight or upstream extras', async () => {
    const output = await html(props())
    expect(output).toContain('Bobina 1')
    expect(output).toContain('Bobina 2')
    expect(output).toContain('Peso restante</dt><dd>Não informado')
    expect(output).toContain('Nenhuma bobina será atribuída')
    expect(output).not.toContain('RFID')
    expect(output).not.toContain('1000')
    expect(output).toContain('aria-label="Páginas de bobinas"')
    const invalid = props({
      page: {
        generation: 1,
        result: {
          kind: 'page',
          observedFrom: 1,
          observedTo: 2,
          rows: [{ ...row(), extra: { secret: 'UPSTREAM' } }],
          nextCursor: null,
        },
      },
    })
    const refused = await html(invalid)
    expect(refused).not.toContain('UPSTREAM')
    expect(refused).not.toContain('Bobina 1')
    expect(refused).toContain('indisponível')
  })
  it.each([
    ['empty', 'Nenhuma página de bobinas recebida.'],
    ['loading', 'Carregando bobinas.'],
    ['refused', 'Consulta de bobinas indisponível para este contexto.'],
    ['expired', 'A página de bobinas expirou.'],
    ['changed-generation', 'O contexto mudou.'],
  ])('shows literal %s state without stale rows', async (status, message) => {
    const output = await html(props({ status }))
    expect(output).toContain(message)
    expect(output).not.toContain('Bobina 1')
  })
  it('hides suggestions, search and actions for an ineligible parent view', async () => {
    const output = await html(props({ eligible: false }))
    expect(output).not.toContain('Bobina 1')
    expect(output).not.toContain('<input')
    expect(output).not.toContain('<button')
    const h = harness(props({ eligible: false }))
    try {
      expect(h.events).toEqual([])
      expect(h.buttons()).toEqual([])
    } finally {
      h.stop()
    }
  })
  it('rejects over two rows, old generations and handles an empty page', async () => {
    const cases: [number, ReturnType<typeof row>[], string][] = [
      [1, [row(), row(2), row(3)], 'o limite é de duas bobinas'],
      [0, [row()], 'O contexto mudou'],
      [1, [], 'Nenhuma bobina encontrada'],
    ]
    for (const [generation, rows, message] of cases) {
      const output = await html(
        props({
          page: {
            generation,
            result: {
              kind: 'page',
              observedFrom: 1,
              observedTo: 2,
              rows,
              nextCursor: null,
            },
          },
        }),
      )
      expect(output).toContain(message)
      expect(output).not.toContain('Bobina 1')
    }
  })
  it('emits explicit bounded intents, never automatically on render or selection', () => {
    const h = harness(props())
    try {
      expect(h.events).toEqual([])
      h.render()
      expect(h.events).toEqual([])
      handler(h.buttons()[0], 'onClick')
      expect(h.events).toEqual([['select', { generation: 1, spoolId: 1 }]])
      handler(h.buttons().at(-1), 'onClick')
      handler(h.buttons()[2], 'onClick')
      handler(h.buttons()[3], 'onClick')
      expect(h.events).toEqual([
        ['select', { generation: 1, spoolId: 1 }],
        ['current-row-review', { generation: 1, spoolId: 1 }],
        ['previous', { generation: 1 }],
        ['next', { generation: 1 }],
      ])
      const input = () =>
        nodes(h.render()).find((node) => node.type === 'input')
      const form = () => nodes(h.render()).find((node) => node.type === 'form')
      for (const invalid of [
        ' x',
        'x ',
        'x\n',
        'e\u0301',
        'x'.repeat(65),
        '\ud800',
      ]) {
        handler(input(), 'onUpdate:modelValue', invalid)
        handler(form(), 'onSubmit', { preventDefault() {} })
        expect(h.events).toHaveLength(4)
      }
      handler(input(), 'onUpdate:modelValue', 'á'.repeat(64))
      handler(form(), 'onSubmit', { preventDefault() {} })
      expect(h.events.at(-1)).toEqual([
        'search',
        { generation: 1, search: 'á'.repeat(64) },
      ])
    } finally {
      h.stop()
    }
  })
  it('clears selection and facts synchronously on generation or eligibility change', async () => {
    const h = harness(props())
    try {
      handler(h.buttons()[0], 'onClick')
      const oldReview = h.buttons().at(-1)
      h.state.generation = 2
      const output = await renderToString(createSSRApp({ render: h.render }))
      expect(output).not.toContain('Bobina 1')
      expect(output).not.toContain('Revisar dados atuais')
      handler(oldReview, 'onClick')
      expect(h.events).toHaveLength(1)
      h.state.generation = 1
      expect(h.buttons()).toHaveLength(4)
      handler(h.buttons()[0], 'onClick')
      h.state.eligible = false
      expect(h.buttons()).toEqual([])
      h.state.eligible = true
      expect(h.buttons()).toHaveLength(4)
    } finally {
      h.stop()
    }
  })
  it('guards disabled navigation, archived rows and loading actions at the handler', () => {
    const h = harness(
      props({
        hasPrevious: false,
        page: {
          generation: 1,
          result: {
            kind: 'page',
            observedFrom: 1,
            observedTo: 2,
            rows: [{ ...row(), archived: true }],
            nextCursor: null,
          },
        },
      }),
    )
    try {
      for (const button of h.buttons()) {
        expect(button.props?.disabled).toBe(true)
        handler(button, 'onClick')
      }
      expect(h.events).toEqual([])
      const previous = h.buttons()[1]
      h.state.status = 'loading'
      handler(previous, 'onClick')
      handler(
        nodes(h.render()).find((node) => node.type === 'form'),
        'onSubmit',
        { preventDefault() {} },
      )
      expect(h.events).toEqual([])
      expect(h.buttons()).toEqual([])
    } finally {
      h.stop()
    }
  })
  it('does not infer review success from selection and reports current-row comparison', async () => {
    const h = harness(props())
    try {
      handler(h.buttons()[0], 'onClick')
      const render = () => renderToString(createSSRApp({ render: h.render }))
      expect(await render()).not.toContain('Os dados conferem')
      const cases: [ReturnType<typeof row> | null, string][] = [
        [null, 'não está mais disponível'],
        [{ ...row(), archived: true }, 'foi arquivada'],
        [{ ...row(), material: 'PETG' }, 'dados da bobina mudaram'],
        [row(), 'Nenhuma bobina foi atribuída'],
      ]
      for (const [current, text] of cases) {
        h.state.review = {
          generation: 1,
          result: { kind: 'row', observedFrom: 2, observedTo: 3, row: current },
        }
        expect(await render()).toContain(text)
      }
      h.state.review = {
        generation: 0,
        result: { kind: 'row', observedFrom: 2, observedTo: 3, row: row() },
      }
      expect(await render()).toContain('outro contexto')
      expect(h.events).toEqual([['select', { generation: 1, spoolId: 1 }]])
    } finally {
      h.stop()
    }
  })
})
