// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'
import { effectScope, ref, type Component } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  readReplaySpoolWeights,
  useReplaySpoolWeights,
  type ReplayWeightSelection,
  type ReplaySpoolWeights,
} from '../../../apps/farm/app/utils/replay-spool-weights.ts'

const selection = (): ReplayWeightSelection => ({
  scope: 'farm-library/farm-a/epoch-1/assignment-a',
  printerKey: 'printer-a',
  slot: 'ams:0:0',
  version: 'version-a',
})
const assignment = {
  farmId: 'farm-a',
  printerId: 'assignment-a',
  slotKind: 'ams',
  slotIndex: 0,
  spoolId: 7,
  unassignedAt: null,
}
const spool = {
  id: 7,
  archived: false,
  remaining_weight: 250,
  initial_weight: 1000,
  filament: { weight: 2000 },
}
const scopes: ReturnType<typeof effectScope>[] = []
let Comparison: Component
beforeAll(async () => {
  const { outputFiles } = await build({
    stdin: {
      contents: `export { default } from './FilamentMatch.vue'`,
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
        name: 'vue',
        setup(builder) {
          builder.onLoad({ filter: /\.vue$/ }, ({ path }) => {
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
  Comparison = module.exports.default!
})
afterEach(() => {
  scopes.splice(0).forEach((scope) => scope.stop())
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
function api(item: unknown = spool, bindings: unknown[] = [assignment]) {
  const fetch = vi.fn(async (url: string) =>
    url.endsWith('/slots') ? { assignments: bindings } : { item },
  )
  vi.stubGlobal('$fetch', fetch)
  return fetch
}
function workflow() {
  const scope = effectScope()
  scopes.push(scope)
  const current = ref<ReplayWeightSelection | null>(selection())
  const read = vi.fn(
    async (_selected: ReplayWeightSelection, signal: AbortSignal) =>
      readReplaySpoolWeights('farm-a', 'assignment-a', _selected.slot, signal),
  )
  const review = scope.run(() =>
    useReplaySpoolWeights(
      () => current.value,
      () => read,
    ),
  )!
  return { current, read, ...review }
}
const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}
async function render(
  weights: ReplaySpoolWeights | null,
  percentages = true,
  spoolman = 70,
) {
  return renderToString(
    createSSRApp(Comparison, {
      index: 1,
      required: { type: 'PLA', colour: '#ff0000' },
      matched: {
        label: 'Slot 0',
        materialType: 'PLA',
        colorHex: '00ff00',
        ...(percentages
          ? { spoolmanRemainingPercent: spoolman, remainingPercent: 90 }
          : {}),
        ...weights,
      },
    }),
  )
}

describe('replay selected spool display workflow', () => {
  it('falls back from an unusable Spoolman percentage to the printer percentage', async () => {
    expect(await render(null, true, -1)).toContain(
      '90%, informado pela impressora',
    )
  })
  it('reads the selected built-in spool and displays grams before conflicting percentages', async () => {
    const fetch = api()
    const review = workflow()
    await vi.waitFor(() =>
      expect(review.weights.value).toEqual({
        spoolmanRemainingWeight: 250,
        spoolmanInitialWeight: 1000,
      }),
    )
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/farms/farm-a/spool-library/slots',
      '/api/farms/farm-a/spool-library/spools/7',
    ])
    const html = await render(review.weights.value)
    expect(html).toContain('250 g de 1.000 g (25%)')
    expect(html).toContain('aria-valuenow="25"')
    // File swatch stays full and retains the requested color.
    expect(html.split('data-side="slot"')[0]).toContain('data-level="1"')
    expect(html.split('data-side="slot"')[0]).toContain('#ff0000')
  })
  it.each([
    ['missing', null],
    ['archived', { ...spool, archived: true }],
    ['mismatched ID', { ...spool, id: 8 }],
    ['negative', { ...spool, remaining_weight: -1 }],
    ['nonfinite', { ...spool, initial_weight: Infinity }],
    ['zero initial', { ...spool, initial_weight: 0 }],
    ['malformed', { ...spool, remaining_weight: '250' }],
  ])('falls back for %s source weights', async (_label, item) => {
    api(item)
    const review = workflow()
    await settle()
    expect(review.weights.value).toBeNull()
    expect(await render(review.weights.value)).toContain(
      '70%, informado pelo Spoolman',
    )
    expect(await render(review.weights.value, false)).toContain(
      'Quantidade desconhecida',
    )
  })
  it('uses upstream filament nominal weight only when initial weight is absent', async () => {
    api({ ...spool, initial_weight: null })
    expect(
      await readReplaySpoolWeights(
        'farm-a',
        'assignment-a',
        'ams:0:0',
        new AbortController().signal,
      ),
    ).toEqual({ spoolmanRemainingWeight: 250, spoolmanInitialWeight: 2000 })
  })
  it.each([
    [{ ...assignment, farmId: 'farm-b' }],
    [{ ...assignment, printerId: 'other-printer' }],
    [{ ...assignment, unassignedAt: 5 }],
    [{ ...assignment, slotIndex: 1 }],
    [assignment, assignment],
    [],
  ])(
    'does not merge absent or ambiguous farm/slot bindings: %j',
    async (...bindings) => {
      const fetch = api(spool, bindings)
      expect(
        await readReplaySpoolWeights(
          'farm-a',
          'assignment-a',
          'ams:0:0',
          new AbortController().signal,
        ),
      ).toBeNull()
      expect(fetch).toHaveBeenCalledTimes(1)
    },
  )
  it('expires the snapshot without another read', async () => {
    vi.useFakeTimers()
    api()
    const review = workflow()
    await settle()
    expect(review.weights.value).not.toBeNull()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(review.weights.value).toBeNull()
    expect(review.read).toHaveBeenCalledTimes(1)
  })
  it('does not reread or renew freshness when the same identity is recomputed', async () => {
    vi.useFakeTimers()
    api()
    const review = workflow()
    await settle()
    expect(review.weights.value?.spoolmanRemainingWeight).toBe(250)
    await vi.advanceTimersByTimeAsync(20_000)
    review.current.value = { ...selection() }
    await settle()
    expect(review.read).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(review.weights.value).toBeNull()
  })
  it.each(['scope', 'printerKey', 'slot', 'version'] as const)(
    'clears weights and refuses a late response after %s changes',
    async (identity) => {
      const scope = effectScope()
      scopes.push(scope)
      const current = ref<ReplayWeightSelection | null>(selection())
      const requests: {
        signal: AbortSignal
        resolve: (value: ReplaySpoolWeights) => void
      }[] = []
      const review = scope.run(() =>
        useReplaySpoolWeights(
          () => current.value,
          () => (_selected, signal) =>
            new Promise((resolve) => requests.push({ signal, resolve })),
        ),
      )!
      current.value = { ...selection(), [identity]: 'changed' }
      expect(requests[0]!.signal.aborted).toBe(true)
      requests[0]!.resolve({
        spoolmanRemainingWeight: 999,
        spoolmanInitialWeight: 1000,
      })
      await settle()
      expect(review.weights.value).toBeNull()
      requests[1]!.resolve({
        spoolmanRemainingWeight: 0,
        spoolmanInitialWeight: 1000,
      })
      await settle()
      expect(review.weights.value?.spoolmanRemainingWeight).toBe(0)
      current.value = null
      expect(review.weights.value).toBeNull()
      expect(requests[1]!.signal.aborted).toBe(true)
    },
  )
})
