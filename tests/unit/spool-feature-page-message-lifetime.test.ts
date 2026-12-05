import { afterEach, expect, test, vi } from 'vitest'
import { effectScope, reactive, ref } from 'vue'
import { useSpoolFeaturePage } from '../../apps/farm/app/composables/useSpoolFeaturePage.ts'

// Nuxt supplies these auto-imports in the app; this test supplies runtime stubs.
declare global {
  const useRoute: typeof import('vue-router').useRoute
  const useRouter: typeof import('vue-router').useRouter
}

const lifecycle = vi.hoisted(() => ({
  mounted: [] as Array<() => Promise<void>>,
  unmount: [] as Array<() => void>,
}))
vi.mock('vue', async (original) => ({
  ...(await original<typeof import('vue')>()),
  onMounted: (callback: () => Promise<void>) =>
    lifecycle.mounted.push(callback),
  onBeforeUnmount: (callback: () => void) => lifecycle.unmount.push(callback),
}))

function deferred() {
  let resolve!: () => void
  let reject!: (cause: Error) => void
  const promise = new Promise<void>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

const scopes: Array<ReturnType<typeof effectScope>> = []
afterEach(() => {
  lifecycle.unmount.forEach((callback) => callback())
  scopes.splice(0).forEach((scope) => scope.stop())
  lifecycle.mounted.length = 0
  lifecycle.unmount.length = 0
  vi.unstubAllGlobals()
})

async function setup() {
  const route = reactive({
    path: '/bobinas/uso',
    query: { farm: 'a' },
    hash: '',
  })
  vi.stubGlobal('useRoute', () => route)
  vi.stubGlobal('useRouter', () => ({ replace: vi.fn() }))
  const fetch = vi.fn(async () => ({
    farms: [{ farmId: 'a' }, { farmId: 'b' }],
    nextAfter: null,
  }))
  vi.stubGlobal('$fetch', fetch)
  const metadata = ref('')
  const load = vi.fn(async (id: string, current: () => boolean) => {
    await Promise.resolve()
    if (current()) metadata.value = id
  })
  const scope = effectScope()
  scopes.push(scope)
  const page = scope.run(() => useSpoolFeaturePage(load))!
  await Promise.all(lifecycle.mounted.map((callback) => callback()))
  await Promise.resolve()
  return { page, route, load, metadata, fetch }
}

async function flushLoad() {
  await Promise.resolve()
  await Promise.resolve()
}

test.each(['success', 'failure'] as const)(
  'held old farm %s preserves the new farm messages, load error and metadata',
  async (outcome) => {
    const { page, route, metadata, load, fetch } = await setup()
    const held = deferred()
    const write = vi.fn(() => held.promise)
    const old = page.act(write, 'Sucesso antigo.', 'Falha antiga.')
    route.query.farm = 'b'
    expect(page.loading.value).toBe(true)
    await flushLoad()
    expect(metadata.value).toBe('b')
    expect(page.loading.value).toBe(false)
    await page.act(async () => {}, 'Sucesso atual.', 'Falha atual.')
    await page.act(
      async () => {
        throw new Error('erro atual')
      },
      '',
      'Falha atual.',
    )
    load.mockRejectedValueOnce(new Error('erro de carga atual'))
    await page.reload()
    const before = {
      status: page.statusMessage.value,
      actionError: page.actionError.value,
      error: page.error.value,
      loading: page.loading.value,
      metadata: metadata.value,
    }
    expect(before).toEqual({
      status: 'Sucesso atual.',
      actionError: 'Falha atual.',
      error: 'Não foi possível carregar os dados. Tente novamente.',
      loading: false,
      metadata: 'b',
    })
    if (outcome === 'success') held.resolve()
    else held.reject(new Error('falha antiga'))
    expect(await old).toBe(outcome === 'success')
    expect({
      status: page.statusMessage.value,
      actionError: page.actionError.value,
      error: page.error.value,
      loading: page.loading.value,
      metadata: metadata.value,
    }).toEqual(before)
    expect(write).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledTimes(1)
  },
)

test('same farm actions still report success and failure without changing loading or metadata', async () => {
  const { page, metadata } = await setup()
  expect(await page.act(async () => {}, 'Salvo.', 'Falha.')).toBe(true)
  expect(page.statusMessage.value).toBe('Salvo.')
  expect(
    await page.act(
      async () => {
        throw new Error('failed')
      },
      '',
      'Falha.',
    ),
  ).toBe(false)
  expect(page.actionError.value).toBe('Falha.')
  expect(page.statusMessage.value).toBe('Salvo.')
  expect(page.loading.value).toBe(false)
  expect(metadata.value).toBe('a')
})

test('an older same farm action cannot overwrite the latest action messages', async () => {
  const { page } = await setup()
  const held = deferred()
  const old = page.act(() => held.promise, 'Antigo.', 'Falha antiga.')
  await page.act(async () => {}, 'Atual.', 'Falha atual.')
  held.reject(new Error('old failure'))
  expect(await old).toBe(false)
  expect(page.statusMessage.value).toBe('Atual.')
  expect(page.actionError.value).toBe('')
})

test('switching away and back invalidates the original farm action', async () => {
  const { page, route } = await setup()
  const held = deferred()
  const old = page.act(() => held.promise, 'Antigo.', 'Falha antiga.')
  route.query.farm = 'b'
  route.query.farm = 'a'
  await flushLoad()
  held.resolve()
  expect(await old).toBe(true)
  expect(page.statusMessage.value).toBe('')
  expect(page.actionError.value).toBe('')
})

test.each(['success', 'failure'] as const)(
  'unmount suppresses held action %s messages',
  async (outcome) => {
    const { page } = await setup()
    await page.act(async () => {}, 'Atual.', 'Falha atual.')
    const held = deferred()
    const pending = page.act(() => held.promise, 'Antigo.', 'Falha antiga.')
    lifecycle.unmount.forEach((callback) => callback())
    if (outcome === 'success') held.resolve()
    else held.reject(new Error('old failure'))
    expect(await pending).toBe(outcome === 'success')
    expect(page.statusMessage.value).toBe('Atual.')
    expect(page.actionError.value).toBe('')
  },
)
