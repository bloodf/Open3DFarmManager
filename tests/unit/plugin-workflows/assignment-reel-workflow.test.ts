import { describe, expect, it, vi } from 'vitest'
import type { SpoolSummary } from '../../../packages/farm-protocol/src/inventory.ts'
import {
  assignmentOptionLabel,
  assignmentSpoolOptions,
  availableAssignmentValue,
} from '../../../apps/farm/app/utils/assignment-spool-options.ts'
import { selectionChange } from '../../../apps/farm/app/utils/orca-farm-materials/selection.ts'

const spool = (
  spoolId: number,
  overrides: Partial<SpoolSummary> = {},
): SpoolSummary => ({
  spoolId,
  name: 'Galaxy',
  material: 'PLA',
  colorHex: 'abcdef',
  remainingGrams: 125,
  remainingPercent: 50,
  location: null,
  archived: false,
  ...overrides,
})

describe('assignment reel workflow', () => {
  it('presents identity, material, colour and quantity, including unknown fields', () => {
    const options = assignmentSpoolOptions([
      spool(7),
      spool(8, {
        name: null,
        material: null,
        colorHex: null,
        remainingGrams: null,
      }),
    ])
    expect(
      assignmentOptionLabel(options.find((item) => item.spoolId === 7)!),
    ).toBe('Spoolman #7 · Galaxy · PLA · #abcdef · 125 g')
    expect(
      assignmentOptionLabel(options.find((item) => item.spoolId === 8)!),
    ).toBe(
      'Spoolman #8 · Nome não informado · Material não informado · Cor não informada · Quantidade desconhecida',
    )
  })

  it('selects the exact identity, rejects taken and malformed identities, and switches explicitly', () => {
    const options = assignmentSpoolOptions([spool(7), spool(8)])
    expect(selectionChange('tool:1', '7', {}, options)).toEqual({
      kind: 'ok',
      assignments: { 'tool:1': 7 },
    })
    expect(selectionChange('tool:1', '8', { 'tool:1': 7 }, options)).toEqual({
      kind: 'ok',
      assignments: { 'tool:1': 8 },
    })
    expect(selectionChange('tool:1', '7', { 'tool:2': 7 }, options)).toEqual({
      kind: 'invalid',
    })
    expect(selectionChange('tool:1', '7x', {}, options)).toEqual({
      kind: 'invalid',
    })
  })

  it('clears a stale display without changing its saved assignment', () => {
    const assignments = { 'tool:1': 7 }
    expect(
      availableAssignmentValue(
        assignments['tool:1'],
        assignmentSpoolOptions([spool(7)]),
      ),
    ).toBe('7')
    expect(
      availableAssignmentValue(
        assignments['tool:1'],
        assignmentSpoolOptions([spool(8)]),
      ),
    ).toBe('')
    expect(assignments).toEqual({ 'tool:1': 7 })
    expect(
      selectionChange(
        'tool:1',
        '7',
        assignments,
        assignmentSpoolOptions([spool(8)]),
      ),
    ).toEqual({ kind: 'invalid' })
  })

  it('excludes missing, malformed, archived and ambiguous identities', () => {
    const options = assignmentSpoolOptions([
      spool(1),
      spool(2, { archived: true }),
      spool(3),
      spool(3),
      spool(4, { colorHex: 'bad' }),
      spool(5, { spoolId: undefined }),
    ])
    expect(options.map((item) => item.spoolId)).toEqual([1])
    expect(availableAssignmentValue(3, options)).toBe('')
  })
})

import { renderFarmComponent } from '../../helpers/render-farm-component.ts'

it('renders the actual assignment chooser with candidate reels and availability gates', async () => {
  const props = {
    farmId: 'farm',
    printerKey: 'printer',
    slots: ['external'],
    materials: [{ slot: 'external', materialType: 'PLA' }],
    availableSpools: [
      spool(7),
      spool(8, { material: null, colorHex: null, remainingGrams: null }),
    ],
  }
  const html = await renderFarmComponent('ActiveSpoolAssign.vue', props)
  expect(html).toContain('Spoolman #7 · Galaxy · PLA · #abcdef · 125 g')
  expect(html).toContain('Material não informado')
  expect(html).toContain('Quantidade desconhecida')
  expect(html).toContain('farm-spool')
  expect(html).toContain('value="7"')
  const managed = await renderFarmComponent('ActiveSpoolAssign.vue', {
    ...props,
    moonrakerManaged: true,
  })
  expect(managed).toContain('atribuição manual fica desligada')
  expect(managed).toMatch(/<select[^>]*disabled/)
  const busy = await renderFarmComponent('ActiveSpoolAssign.vue', {
    ...props,
    busy: true,
  })
  expect(busy).toMatch(/<select[^>]*disabled/)
  const missing = await renderFarmComponent('ActiveSpoolAssign.vue', {
    ...props,
    availableSpools: undefined,
  })
  expect(missing).toContain('Inventário de bobinas indisponível')
})

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'
import { compileScript, parse } from 'vue/compiler-sfc'
import { createRenderer, h, nextTick, reactive, type Component } from 'vue'

class HostNode {
  children: HostNode[] = []
  parent: HostNode | null = null
  props: Record<string, unknown> = {}
  value = ''
  text = ''
  tagName: string
  constructor(public type: string) {
    this.tagName = type.toUpperCase()
  }
  getRootNode() {
    return { activeElement: null }
  }
  addEventListener() {}
  removeEventListener() {}
  setAttribute() {}
  removeAttribute() {}
}

async function mountAssignment() {
  const source = resolve('apps/farm/app/components/farm/ActiveSpoolAssign.vue')
  const { outputFiles } = await build({
    entryPoints: [source],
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
            if (path !== source)
              return {
                contents: path.endsWith('FarmMaterials.vue')
                  ? `import { h } from 'vue'; export default { setup(_, { slots }) { return () => h('section', slots.selection?.({ slotKey: 'external', label: 'Bobina externa' })) } }`
                  : `export default { render() { return null } }`,
                loader: 'ts',
              }
            const { descriptor } = parse(readFileSync(path, 'utf8'), {
              filename: path,
            })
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
  new Function('require', 'module', outputFiles[0]!.text)(
    createRequire(import.meta.url),
    module,
  )
  const renderer = createRenderer<HostNode, HostNode>({
    createElement: (type) => new HostNode(type),
    createText: (text) => Object.assign(new HostNode('#text'), { text }),
    createComment: (text) => Object.assign(new HostNode('#comment'), { text }),
    setText: (node, text) => {
      node.text = text
    },
    setElementText: (node, text) => {
      node.text = text
      node.children = []
    },
    parentNode: (node) => node.parent,
    nextSibling: (node) => {
      const siblings = node.parent?.children ?? []
      return siblings[siblings.indexOf(node) + 1] ?? null
    },
    insert: (node, parent, anchor) => {
      node.parent = parent
      const index = anchor ? parent.children.indexOf(anchor) : -1
      if (index < 0) parent.children.push(node)
      else parent.children.splice(index, 0, node)
    },
    remove: (node) => {
      if (node.parent)
        node.parent.children = node.parent.children.filter(
          (child) => child !== node,
        )
    },
    patchProp: (node, key, _previous, value) => {
      node.props[key] = value
      if (key === 'value') node.value = String(value ?? '')
    },
  })
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }
  vi.stubGlobal('window', { localStorage: storage })
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('HTMLSelectElement', HostNode)
  vi.stubGlobal('Document', class {})
  vi.stubGlobal('ShadowRoot', class {})
  const props = reactive({
    farmId: 'farm',
    printerKey: 'printer',
    slots: ['external'],
    materials: [{ slot: 'external', materialType: 'PLA' }],
    availableSpools: [spool(7), spool(8)] as SpoolSummary[],
    busy: false,
    moonrakerManaged: false,
  })
  const changes: Record<string, number>[] = []
  const root = new HostNode('root')
  const app = renderer.createApp({
    render: () =>
      h(module.exports.default!, {
        ...props,
        onChange: (value: Record<string, number>) => changes.push(value),
      }),
  })
  app.mount(root)
  const find = (node: HostNode, type: string): HostNode | undefined =>
    node.type === type
      ? node
      : node.children.map((child) => find(child, type)).find(Boolean)
  return { props, changes, root, find, app, values }
}

it('mounts the chooser and preserves explicit assignment across identity switches and refresh', async () => {
  const mounted = await mountAssignment()
  try {
    const select = mounted.find(mounted.root, 'select')!
    const change = select.props.onChange as (event: Event) => void
    select.value = '7'
    change({ target: select } as unknown as Event)
    await nextTick()
    expect(mounted.changes.at(-1)).toEqual({ external: 7 })
    select.value = '8'
    change({ target: select } as unknown as Event)
    await nextTick()
    expect(mounted.changes.at(-1)).toEqual({ external: 8 })
    select.value = '07'
    change({ target: select } as unknown as Event)
    await nextTick()
    expect(mounted.changes.at(-1)).toEqual({ external: 8 })
    mounted.props.availableSpools = [spool(7)]
    await nextTick()
    expect(select.value).toBe('')
    expect(mounted.changes.at(-1)).toEqual({ external: 8 })
    expect([...mounted.values.values()]).toContain('{"external":8}')
    expect(mounted.find(mounted.root, 'button')?.props.disabled).toBe(true)
  } finally {
    mounted.app.unmount()
    vi.unstubAllGlobals()
  }
})
