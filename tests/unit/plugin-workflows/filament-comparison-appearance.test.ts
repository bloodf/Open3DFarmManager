// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
// OuiSpool expected paints (MIT, Copyright (c) 2026 bloodf; see notices/orca-ui-foundation-MIT.txt).
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  createRenderer,
  createSSRApp,
  h,
  nextTick,
  shallowRef,
  type Component,
} from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'
import type { MatchedSlot } from '../../../apps/farm/app/utils/filament-match.ts'

const require = createRequire(import.meta.url)
let component: Component
beforeAll(async () => {
  const { outputFiles } = await build({
    stdin: {
      contents: "export { default } from './FilamentMatch.vue'",
      resolveDir: resolve('apps/farm/app/components/library'),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['vue'],
    write: false,
    plugins: [
      {
        name: 'real-sfc',
        setup(b) {
          b.onLoad({ filter: /\.vue$/ }, ({ path }) => {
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
  if (!module.exports.default) throw new Error('Component compilation failed')
  component = module.exports.default
})
const required = { type: 'PLA', colour: '#ff0000' }
const legacy: MatchedSlot = {
  label: 'Slot 1',
  materialType: 'PLA',
  colorHex: 'FF0000FF',
  remainingPercent: 60,
}
const render = (matched: unknown) =>
  renderToString(createSSRApp(component, { index: 1, required, matched }))
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

describe('material comparison reel appearance', () => {
  it.each([
    [
      undefined,
      'linear-gradient(90deg, #ff0000 0% 50%, #0000ff 50% 100%)',
      'lado a lado',
    ],
    [
      'coaxial',
      'conic-gradient(#ff0000 0deg 180deg, #0000ff 180deg 360deg)',
      'coaxial',
    ],
    [
      'longitudinal',
      'linear-gradient(135deg, #ff0000, #0000ff)',
      'longitudinal',
    ],
  ])(
    'reuses the pinned winding paint for %s without changing matching or required colour',
    async (direction, paint, label) => {
      const html = await render({
        ...legacy,
        colors: ['#FF0000', '0000FFFF'],
        direction,
      })
      expect(html).toContain(`--farm-spool-paint:${paint}`)
      expect(html).toContain('--farm-spool-paint:#ff0000')
      expect(html).toContain('data-kind="match"')
      expect(text(html)).toContain('Filamento 1 do arquivo PLA #ff0000')
      expect(text(html)).toContain(
        `Slot 1 PLA Cores #ff0000, #0000ff (${label})`,
      )
      expect(text(html)).toContain('60%, informado pela impressora')
      expect(html.match(/class="farm-spool"/g)).toHaveLength(2)
    },
  )

  it('retains legacy paint, amounts and visible matching results', async () => {
    const html = await render(legacy)
    expect(text(html)).toContain('Slot 1 PLA Cor #ff0000')
    expect(text(html)).toContain('Combina: material e cor iguais.')
    expect(html).toContain('aria-valuenow="60"')
    const weighed = await render({
      ...legacy,
      colors: ['ff0000', '0000ff'],
      spoolmanRemainingWeight: 250,
      spoolmanInitialWeight: 1000,
      spoolmanRemainingPercent: 80,
    })
    expect(text(weighed)).toContain('250 g de 1.000 g (25%)')
    expect(weighed).toContain('aria-valuenow="25"')
    const percent = await render({ ...legacy, spoolmanRemainingPercent: 80 })
    expect(text(percent)).toContain('80%, informado pelo Spoolman')
    const differs = await render({
      ...legacy,
      materialType: 'PETG',
      colorHex: '0000FFFF',
      colors: ['ff0000', '0000ff'],
    })
    expect(text(differs)).toContain(
      'Material diferente: o arquivo pede PLA, o slot tem PETG.',
    )
    expect(differs).toContain('data-kind="material-differs"')
    const colour = await render({
      ...legacy,
      colorHex: '0000FFFF',
      colors: ['ff0000', '0000ff'],
    })
    expect(text(colour)).toContain('Material igual, cor diferente.')
  })

  it.each([
    { colors: 42, direction: 'invalid' },
    {
      colors: [null, 123, {}, 'url(https://invalid.test)', 'bad'],
      direction: {},
    },
    { colors: [] },
  ])('falls back safely for malformed paint inputs %j', async (bad) => {
    const html = await render({ ...legacy, ...bad })
    expect(text(html)).toContain('Slot 1 PLA Cor #ff0000')
    expect(html).toContain('--farm-spool-paint:#ff0000')
    expect(html).not.toContain('gradient(')
    expect(html).not.toContain('invalid.test')
  })

  it('keeps the legacy primary colour ahead of a single winding colour', async () => {
    const html = await render({
      ...legacy,
      colors: ['#0000ff'],
      direction: 'coaxial',
    })
    expect(text(html)).toContain('Slot 1 PLA Cor #ff0000')
    expect(html).not.toContain('--farm-spool-paint:#0000ff')
    expect(html).not.toContain('gradient(')
    const filtered = await render({
      ...legacy,
      colors: [null, '#ff0000', 'invalid', '#0000ff'],
      direction: 'invalid',
    })
    expect(text(filtered)).toContain('Cores #ff0000, #0000ff (lado a lado)')
    expect(filtered).toContain(
      '--farm-spool-paint:linear-gradient(90deg, #ff0000 0% 50%, #0000ff 50% 100%)',
    )
  })

  it('keeps missing colour, material and amount explicit, including a single supported colour', async () => {
    const html = await render({ label: 'Slot 2' })
    expect(text(html)).toContain(
      'Slot 2 Material não informado Cor não informada',
    )
    expect(text(html)).toContain('Quantidade desconhecida')
    expect(text(html)).toContain(
      'O slot não informa o material: não dá para conferir.',
    )
    expect(html).toContain('--farm-spool-paint:var(--ops-idle)')
    const multiOnly = await render({
      label: 'Slot 2',
      materialType: 'PLA',
      colors: ['bad', '#0000ff'],
    })
    expect(text(multiOnly)).toContain('Cor #0000ff')
    expect(multiOnly).toContain('--farm-spool-paint:#0000ff')
    expect(multiOnly).toContain('data-kind="colour-unknown"')
    const absent = await render(null)
    expect(text(absent)).toContain('Nenhum slot escolhido para este filamento.')
    expect(absent).not.toContain('data-side="slot"')
  })
})

// Vue's real renderer with an in-memory host: reactive updates without a browser,
// DOM library, network, or a replacement for either production component.
class HostNode {
  parent: HostNode | null = null
  children: HostNode[] = []
  props: Record<string, unknown> = {}
  constructor(
    public tag: string,
    public text = '',
  ) {}
}
const host = createRenderer<HostNode, HostNode>({
  createElement: (tag) => new HostNode(tag),
  createText: (value) => new HostNode('#text', value),
  createComment: (value) => new HostNode('#comment', value),
  setText: (node, value) => {
    node.text = value
  },
  setElementText: (node, value) => {
    node.children = []
    node.text = value
  },
  parentNode: (node) => node.parent,
  nextSibling: (node) =>
    node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
  patchProp: (node, key, _old, value) => {
    node.props[key] = value
  },
  insert: (node, parent, anchor) => {
    if (node.parent)
      node.parent.children.splice(node.parent.children.indexOf(node), 1)
    node.parent = parent
    const at = anchor ? parent.children.indexOf(anchor) : -1
    parent.children.splice(at < 0 ? parent.children.length : at, 0, node)
  },
  remove: (node) => {
    if (node.parent)
      node.parent.children.splice(node.parent.children.indexOf(node), 1)
    node.parent = null
  },
})
const allNodes = (node: HostNode): HostNode[] => [
  node,
  ...node.children.flatMap(allNodes),
]
const hostText = (node: HostNode): string =>
  [node.text, ...node.children.map(hostText)].join(' ')

it('replaces and clears reel appearance as farm, printer and stale selections change', async () => {
  const matched = shallowRef<MatchedSlot | null>({
    ...legacy,
    colors: ['ff0000', '0000ff'],
    direction: 'coaxial',
  })
  const root = new HostNode('root')
  const app = host.createApp({
    setup: () => () =>
      h(component, { index: 1, required, matched: matched.value }),
  })
  app.mount(root)
  const slotPaints = () =>
    allNodes(root)
      .filter((node) => node.props.class === 'farm-spool-art')
      .map((node) => node.props.style)
  try {
    expect(slotPaints()[1]).toEqual({
      width: '44px',
      height: '44px',
      '--farm-spool-paint':
        'conic-gradient(#ff0000 0deg 180deg, #0000ff 180deg 360deg)',
    })
    // Parent clears a stale selection when its farm changes.
    matched.value = null
    await nextTick()
    expect(slotPaints()).toHaveLength(1)
    expect(hostText(root)).toContain(
      'Nenhum slot escolhido para este filamento.',
    )
    expect(hostText(root)).not.toContain('Slot 1')
    // A different printer provides a legacy single-colour slot.
    matched.value = {
      label: 'Slot 4',
      materialType: 'PETG',
      colorHex: '00FF00FF',
    }
    await nextTick()
    expect(slotPaints()[1]).toEqual({
      width: '44px',
      height: '44px',
      '--farm-spool-paint': '#00ff00',
    })
    expect(hostText(root)).toContain('Slot 4')
    expect(hostText(root)).toContain('Cor #00ff00')
    expect(hostText(root)).not.toContain('coaxial')
    expect(hostText(root)).toContain('Quantidade desconhecida')
    // A subsequent status payload has no appearance: no stale green winding.
    matched.value = { label: 'Slot 4' }
    await nextTick()
    expect(hostText(root)).toContain('Cor não informada')
    expect(slotPaints()[1]).toEqual({
      width: '44px',
      height: '44px',
      '--farm-spool-paint': 'var(--ops-idle)',
    })
  } finally {
    app.unmount()
  }
})
