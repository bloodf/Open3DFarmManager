// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { build } from 'esbuild'
import { compileScript, parse } from 'vue/compiler-sfc'
import { readFile, mkdir, rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Component, RendererOptions } from 'vue'

interface Node {
  type: string
  text: string
  props: Record<string, unknown>
  children: Node[]
  options: Node[]
  addEventListener: () => void
  parent: Node | null
}
const node = (type: string, text = ''): Node => ({
  type,
  text,
  props: {},
  children: [],
  parent: null,
  options: [],
  addEventListener() {},
})
const options: RendererOptions<Node, Node> = {
  createElement: node,
  createText: (text) => node('#text', text),
  createComment: (text) => node('#comment', text),
  setText: (el, text) => {
    el.text = text
  },
  setElementText: (el, text) => {
    el.text = text
    el.children = []
  },
  patchProp: (el, key, _old, value) => {
    el.props[key] = value
  },
  parentNode: (el) => el.parent,
  nextSibling: (el) =>
    el.parent?.children[el.parent.children.indexOf(el) + 1] ?? null,
  insert(el, parent, anchor) {
    if (el.parent) el.parent.children.splice(el.parent.children.indexOf(el), 1)
    el.parent = parent
    const index = anchor ? parent.children.indexOf(anchor) : -1
    if (index < 0) parent.children.push(el)
    else parent.children.splice(index, 0, el)
  },
  remove(el) {
    if (el.parent) el.parent.children.splice(el.parent.children.indexOf(el), 1)
  },
}
const flatten = (root: Node): Node[] => [
  root,
  ...root.children.flatMap(flatten),
]
const text = (root: Node): string =>
  flatten(root)
    .map((el) => el.text)
    .join(' ')
const spool = (id = 1) => ({
  id,
  registered: '2026-12-01',
  archived: false,
  used_weight: 500,
  used_length: 0,
  remaining_weight: 500,
  initial_weight: 1000,
  price: 80,
  location: 'Estante A',
  extra: {},
  filament: {
    id: 2,
    registered: '2026-12-01',
    name: 'PLA azul',
    material: 'PLA',
    density: 1.24,
    diameter: 1.75,
    weight: 1000,
    extra: {},
  },
})
interface Runtime {
  Page: Component
  Detail: Component
  createRenderer: typeof import('vue').createRenderer
  nextTick: typeof import('vue').nextTick
  reactive: typeof import('vue').reactive
  farmId: { value: string | null }
}
let runtime: Runtime
const taskTmp = process.env.ORQ_TMP
if (!taskTmp) throw new Error('ORQ_TMP is required')
const bundleDir = resolve(taskTmp, 'spool-detail-unit-bundle')
beforeAll(async () => {
  await mkdir(bundleDir, { recursive: true })
  const farmModule = `import { ref } from 'vue'; export const farmId = ref(null); export function useSpoolLibraryFarm() { return { farms: ref([]), farmId, loadingFarm: ref(false), farmLoadError: ref(''), signInRequired: ref(false), noFarm: ref(false), loadFarms: async () => { farmId.value = 'farm-a' }, selectFarm: (id) => { farmId.value = id } } }`
  await build({
    stdin: {
      contents: `export { default as Page } from './apps/farm/app/pages/bobinas/index.vue'; export { default as Detail } from './apps/farm/app/components/spool-library/SelectedSpoolDetail.vue'; export { createRenderer, nextTick, reactive } from 'vue'; export { farmId } from './apps/farm/app/composables/useSpoolLibraryFarm.ts'`,
      resolveDir: process.cwd(),
    },
    outfile: resolve(bundleDir, 'workflow.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    plugins: [
      {
        name: 'workflow-components',
        setup(builder) {
          builder.onLoad({ filter: /useSpoolLibraryFarm\.ts$/ }, () => ({
            contents: farmModule,
            loader: 'ts',
          }))
          builder.onLoad({ filter: /\.vue$/ }, async ({ path }) => {
            if (
              !path.endsWith('/bobinas/index.vue') &&
              !path.endsWith('/SelectedSpoolDetail.vue')
            ) {
              if (/Dialog\.vue$/.test(path))
                return {
                  contents: 'export default { render() { return null } }',
                  loader: 'js',
                }
              return {
                contents: `import { h } from 'vue'; export default { inheritAttrs: false, setup(_, { attrs, slots }) { return () => h(${path.endsWith('/Button.vue') ? "'button'" : path.endsWith('/SpoolArt.vue') ? "'img'" : "'div'"}, attrs, slots.default?.()) } }`,
                loader: 'js',
              }
            }
            const { descriptor } = parse(await readFile(path, 'utf8'), {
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
  runtime = await import(pathToFileURL(resolve(bundleDir, 'workflow.mjs')).href)
})
afterAll(async () => {
  await rm(bundleDir, { recursive: true, force: true })
})
async function settle() {
  await Promise.resolve()
  await runtime.nextTick()
  await Promise.resolve()
  await runtime.nextTick()
}
function mount(component: Component, props = {}) {
  const root = node('root')
  const app = runtime.createRenderer(options).createApp(component, props)
  app.config.globalProperties.$fetch = undefined
  app.mount(root)
  return { root, app }
}
function button(root: Node, label: string) {
  const found = flatten(root).find(
    (el) => el.type === 'button' && el.props['aria-label'] === label,
  )
  if (!found) throw new Error(`Missing button ${label}`)
  return found
}
function click(el: Node) {
  if (!el.props.disabled) (el.props.onClick as () => void)()
}

describe('selected spool public workflow', () => {
  it('opens a farm-scoped detail from the list, preserves zero and supported source price per kg', async () => {
    const calls: string[] = []
    Object.assign(globalThis, {
      useRoute: () => ({ query: {} }),
      $fetch: async (url: string) => {
        calls.push(url)
        if (url.endsWith('/spools/1'))
          return { item: { ...spool(), remaining_weight: 0 } }
        return {
          items: url.endsWith('/spools') ? [spool()] : [],
          total: 1,
          canWrite: true,
        }
      },
    })
    runtime.farmId.value = null
    const { root, app } = mount(runtime.Page)
    try {
      await settle()
      click(button(root, 'Ver detalhes da bobina #1'))
      await settle()
      expect(calls).toContain('/api/farms/farm-a/spool-library/spools/1')
      expect(text(root)).toContain('Detalhes da bobina #1')
      expect(text(root)).toContain('0 g')
      expect(text(root)).toContain('Estante A')
      expect(text(root)).toContain('80 por kg')
      click(button(root, 'Ver detalhes da bobina #1'))
      await settle()
      expect(button(root, 'Registrar uso da bobina #1').props.disabled).toBe(
        false,
      )
      expect(text(root)).toContain('Estatísticas de impressões indisponíveis')
      click(button(root, 'Fechar detalhes da bobina'))
      await settle()
      expect(text(root)).not.toContain('Detalhes da bobina #1')
    } finally {
      app.unmount()
    }
  })

  it.each([
    ['malformed', { item: { ...spool(), filament: null } }],
    ['wrong identity', { item: spool(9) }],
    ['missing', {}],
    ['invalid amount', { item: { ...spool(), remaining_weight: '500' } }],
    ['unavailable', null],
    ['archived', { item: { ...spool(), archived: true } }],
  ])('rejects %s detail before row actions', async (_name, response) => {
    const mutations: string[] = []
    Object.assign(globalThis, {
      useRoute: () => ({ query: {} }),
      $fetch: async (url: string, opts: { method?: string } = {}) => {
        if (opts.method) mutations.push(url)
        if (url.endsWith('/spools/1')) {
          if (response === null) throw new Error('404')
          return response
        }
        return {
          items: url.endsWith('/spools') ? [spool()] : [],
          total: 1,
          canWrite: true,
        }
      },
    })
    runtime.farmId.value = null
    const { root, app } = mount(runtime.Page)
    try {
      await settle()
      click(button(root, 'Ver detalhes da bobina #1'))
      await settle()
      expect(button(root, 'Registrar uso da bobina #1').props.disabled).toBe(
        true,
      )
      expect(button(root, 'Editar bobina #1').props.disabled).toBe(true)
      click(button(root, 'Registrar uso da bobina #1'))
      expect(mutations).toEqual([])
      click(button(root, 'Fechar detalhes da bobina'))
      await settle()
      expect(button(root, 'Registrar uso da bobina #1').props.disabled).toBe(
        true,
      )
      expect(text(root)).not.toContain('80 por kg')
    } finally {
      app.unmount()
    }
  })

  it('shows unknown amount and preserves a zero original weight instead of inventing price statistics', async () => {
    Object.assign(globalThis, {
      $fetch: async () => ({
        item: {
          ...spool(),
          remaining_weight: null,
          initial_weight: 0,
          filament: spool().filament,
        },
      }),
    })
    const { root, app } = mount(runtime.Detail, {
      farmId: 'farm-a',
      spoolId: 1,
    })
    try {
      await settle()
      expect(text(root)).toContain('Quantidade desconhecida')
      expect(text(root)).not.toContain('Preço por kg')
    } finally {
      app.unmount()
    }
  })

  it('clears detail on farm change and ignores late responses from the previous farm', async () => {
    let finish: (value: unknown) => void = () => {
      throw new Error('not requested')
    }
    Object.assign(globalThis, {
      useRoute: () => ({ query: {} }),
      $fetch: async (url: string) => {
        if (url.endsWith('/spools/1'))
          return new Promise((resolve) => {
            finish = resolve
          })
        return {
          items: url.endsWith('/spools') ? [spool()] : [],
          total: 1,
          canWrite: true,
        }
      },
    })
    runtime.farmId.value = null
    const { root, app } = mount(runtime.Page)
    try {
      await settle()
      click(button(root, 'Ver detalhes da bobina #1'))
      await settle()
      runtime.farmId.value = 'farm-b'
      await settle()
      expect(text(root)).not.toContain('Detalhes da bobina #1')
      finish({ item: { ...spool(), location: 'Local antigo' } })
      await settle()
      expect(text(root)).not.toContain('Local antigo')
    } finally {
      app.unmount()
    }
  })
  it('does not replace a newer selected identity with a late spool response', async () => {
    let finish: (value: unknown) => void = () => {
      throw new Error('not requested')
    }
    Object.assign(globalThis, {
      useRoute: () => ({ query: {} }),
      $fetch: async (url: string) => {
        if (url.endsWith('/spools/1'))
          return new Promise((resolve) => {
            finish = resolve
          })
        if (url.endsWith('/spools/2'))
          return { item: { ...spool(2), location: 'Local novo' } }
        return {
          items: url.endsWith('/spools') ? [spool(), spool(2)] : [],
          total: 2,
          canWrite: true,
        }
      },
    })
    runtime.farmId.value = null
    const { root, app } = mount(runtime.Page)
    try {
      await settle()
      click(button(root, 'Ver detalhes da bobina #1'))
      await settle()
      click(button(root, 'Ver detalhes da bobina #2'))
      await settle()
      expect(text(root)).toContain('Detalhes da bobina #2')
      expect(text(root)).toContain('Local novo')
      finish({ item: { ...spool(), location: 'Local antigo' } })
      await settle()
      expect(text(root)).not.toContain('Local antigo')
      expect(text(root)).toContain('Local novo')
    } finally {
      app.unmount()
    }
  })
})
