import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'
import { compileScript, parse } from 'vue/compiler-sfc'
import { expect, test } from 'vitest'

test('usage page requests and exports the selected period and clears stale rows', async () => {
  const page = resolve('apps/farm/app/pages/bobinas/uso.vue')
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'ts',
      contents: `
import { createRenderer, ref, nextTick, h, computed } from 'vue'
import Page from ${JSON.stringify(page)}
import { useSpoolFeaturePage as realUseSpoolFeaturePage } from './apps/farm/app/composables/useSpoolFeaturePage.ts?real'
export const loads = []
export function useSpoolFeaturePage(load) {
  return realUseSpoolFeaturePage((...args) => { const pending = load(...args); loads.push(pending); return pending })
}
export const farmId = ref('')
export const calls = []
let heldReport
export function holdReport() {
  let release
  heldReport = new Promise(resolve => { release = resolve })
  return () => { heldReport = undefined; release() }
}
export let fail = false
export function setFail(value) { fail = value }
export const featureFetch = async (farm, path, options) => {
  calls.push({ farm, path, options })
  if (path === 'usage') return { currency: 'BRL', records: [] }
  if (heldReport) await heldReport
  if (fail) throw new Error('failure')
  return { currency: 'BRL', groupBy: options.query.groupBy, rows: [{ period: farm === 'farm-a' ? '2026-11-30' : '2026-12-01', records: 2, grams: 12.5, cost: 1.23, unpricedRecords: 0 }] }
}
export const fetchPrinters = async () => []
export const fetchSpools = async () => ({ items: [], canWrite: false })
export function useSpoolLibraryFarm() {
  return { farmId, farms: ref([{ farmId: 'farm-a' }, { farmId: 'farm-b' }]), loadingFarm: ref(false), farmLoadError: ref(''), signInRequired: ref(false), noFarm: computed(() => !farmId.value), loadFarms: async () => { farmId.value ||= 'farm-a' }, selectFarm: id => { farmId.value = id } }
}
const renderer = createRenderer({
  createElement: type => ({ type, children: [], props: {}, addEventListener() {}, get options() { return this.children }, get value() { return this.props.value }, set value(value) { this.props.value = value } }),
  createText: text => ({ type: '#text', text }), createComment: text => ({ type: '#comment', text }),
  setText: (node, text) => { node.text = text }, setElementText: (node, text) => { node.children = [{ type: '#text', text }] },
  parentNode: node => node.parent, nextSibling: node => { const siblings = node.parent?.children ?? []; return siblings[siblings.indexOf(node) + 1] ?? null },
  insert: (node, parent, anchor) => { node.parent = parent; const i = parent.children.indexOf(anchor); if (i < 0) parent.children.push(node); else parent.children.splice(i, 0, node) },
  remove: node => { const i = node.parent?.children.indexOf(node); if (i >= 0) node.parent.children.splice(i, 1) },
  patchProp: (node, key, old, value) => { node.props[key] = value },
})
export const root = { children: [] }
globalThis.__usagePageMock = { featureFetch, fetchPrinters, fetchSpools, useSpoolLibraryFarm, useSpoolFeaturePage }
const app = renderer.createApp(Page)
app.mount(root)
export const tick = nextTick
export const unmount = () => { app.unmount(); delete globalThis.__usagePageMock }
export const render = () => h('div')
`,
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    plugins: [
      {
        name: 'page-test',
        setup(builder) {
          builder.onResolve(
            { filter: /useSpoolFeaturePage\.ts\?real$/ },
            () => ({
              path: resolve('apps/farm/app/composables/useSpoolFeaturePage.ts'),
            }),
          )
          builder.onResolve({ filter: /useSpoolLibraryFarm\.ts$/ }, () => ({
            path: 'farm-mock',
            namespace: 'farm-mock',
          }))
          builder.onLoad({ filter: /.*/, namespace: 'farm-mock' }, () => ({
            contents:
              'export const useSpoolLibraryFarm = () => globalThis.__usagePageMock.useSpoolLibraryFarm()',
            loader: 'ts',
          }))
          builder.onResolve({ filter: /useSpoolFeaturePage\.ts$/ }, () => ({
            path: 'mock',
            namespace: 'mock',
          }))
          builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
            resolveDir: resolve('apps/farm/app/composables'),
            contents: `export const featureFetch = (...args) => globalThis.__usagePageMock.featureFetch(...args); export const fetchPrinters = (...args) => globalThis.__usagePageMock.fetchPrinters(...args); export const fetchSpools = (...args) => globalThis.__usagePageMock.fetchSpools(...args); export const useSpoolFeaturePage = (...args) => globalThis.__usagePageMock.useSpoolFeaturePage(...args)`,
          }))
          builder.onResolve({ filter: /components\/.*\.vue$/ }, () => ({
            path: 'stub',
            namespace: 'stub',
          }))
          builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: `import { h } from 'vue'; export default { inheritAttrs: false, setup(_, { slots, attrs }) { return () => h('section', attrs, slots.default?.()) } }`,
            loader: 'ts',
            resolveDir: process.cwd(),
          }))
          builder.onLoad({ filter: /uso\.vue$/ }, ({ path }) => {
            const { descriptor } = parse(readFileSync(path, 'utf8'), {
              filename: path,
            })
            return {
              contents: compileScript(descriptor, {
                id: 'usage',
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
  const source = result.outputFiles[0]!.text
  const module = { exports: {} as Record<string, any> }
  new Function('module', 'exports', 'require', source)(
    module,
    module.exports,
    require,
  )
  const pageApi = module.exports
  const nodes = (node: any): any[] => [
    node,
    ...(node.children ?? []).flatMap(nodes),
  ]
  const text = (node: any): string =>
    node.text ?? (node.children ?? []).map(text).join('')
  const select = (index: number, value: string) => {
    const element = nodes(pageApi.root).filter(
      (node) => node.type === 'select',
    )[index]
    element.props['onUpdate:modelValue'](value)
  }
  const apply = async () => {
    await nodes(pageApi.root)
      .find((node) => node.type === 'form')
      .props.onSubmit({ preventDefault() {} })
    await pageApi.tick()
    await pageApi.tick()
    await pageApi.tick()
  }
  const reportCalls = () =>
    pageApi.calls.filter((call: any) => call.path === 'reports/usage')
  try {
    await pageApi.tick()
    await pageApi.loads.at(-1)
    await pageApi.tick()
    select(2, 'period')
    await pageApi.tick()
    expect(
      nodes(pageApi.root)
        .filter((node) => node.type === 'option')
        .map(text),
    ).toEqual(expect.arrayContaining(['Por período', 'Dia', 'Semana', 'Mês']))
    await apply()
    expect(reportCalls().at(-1).options.query).toEqual({
      groupBy: 'period',
      period: 'day',
    })
    select(3, 'week')
    await pageApi.tick()
    await apply()
    expect(reportCalls().at(-1).options.query).toEqual({
      groupBy: 'period',
      period: 'week',
    })
    expect(text(pageApi.root)).toContain('2026-11-30')
    expect(
      nodes(pageApi.root).find((node) => node.type === 'a').props.href,
    ).toBe(
      '/api/farms/farm-a/spool-library/reports/usage?groupBy=period&format=csv&period=week',
    )
    select(3, 'month')
    await pageApi.tick()
    await apply()
    expect(reportCalls().at(-1).options.query).toEqual({
      groupBy: 'period',
      period: 'month',
    })
    expect(
      nodes(pageApi.root).find((node) => node.type === 'a').props.href,
    ).toBe(
      '/api/farms/farm-a/spool-library/reports/usage?groupBy=period&format=csv&period=month',
    )
    pageApi.setFail(true)
    const releaseReport = pageApi.holdReport()
    const failedApply = apply()
    try {
      await pageApi.tick()
      expect(text(pageApi.root)).toContain('Carregando uso…')
      expect(text(pageApi.root)).not.toContain('2026-11-30')
      expect(
        nodes(pageApi.root).filter((node) => node.type === 'a'),
      ).toHaveLength(0)
      expect(reportCalls().at(-1).options.query).toEqual({
        groupBy: 'period',
        period: 'month',
      })
    } finally {
      releaseReport()
      await failedApply
    }
    expect(text(pageApi.root)).toContain('Não foi possível filtrar o uso.')
    expect(text(pageApi.root)).toContain('Não foi possível carregar o resumo.')
    expect(
      nodes(pageApi.root).filter((node) => node.type === 'a'),
    ).toHaveLength(0)
    expect(text(pageApi.root)).not.toContain('2026-11-30')
    pageApi.setFail(false)
    await apply()
    pageApi.farmId.value = 'farm-b'
    await pageApi.tick()
    expect(text(pageApi.root)).not.toContain('2026-11-30')
    await pageApi.loads.at(-1)
    await pageApi.tick()
    await pageApi.tick()
    await pageApi.tick()
    expect(reportCalls().at(-1)).toMatchObject({
      farm: 'farm-b',
      options: { query: { groupBy: 'period', period: 'month' } },
    })
    select(2, 'job')
    await pageApi.tick()
    await apply()
    expect(reportCalls().at(-1)).toMatchObject({
      farm: 'farm-b',
      options: { query: { groupBy: 'job' } },
    })
  } finally {
    pageApi.unmount()
  }
})
