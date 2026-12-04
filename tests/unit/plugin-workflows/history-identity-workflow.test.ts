// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest'
import { renderFarmComponent } from '../../helpers/render-farm-component.ts'
import { mergeHistory } from '../../../apps/farm/app/components/printer-detail/history-view.ts'

describe('printer history identity', () => {
  it('keeps same-name jobs separate and distinguishes missing and unknown outcomes', () => {
    const jobs = ['', 'future'].map((state, index) => ({
      id: String(index),
      file: 'part.gcode',
      state,
      startedAtMs: 1000,
      durationSeconds: 1,
    }))
    const rows = mergeHistory(jobs, [
      {
        id: 'job',
        printerKey: 'p',
        outcome: 'completed',
        filename: 'part.gcode',
        endedAt: 2000,
      },
    ])
    expect(rows).toHaveLength(3)
    expect(rows.map((row) => row.outcome)).toEqual([
      'Não informado',
      'Resultado desconhecido',
      'Concluído',
    ])
    expect(rows.map((row) => row.source)).toEqual([
      'moonraker',
      'moonraker',
      'openfarm',
    ])
  })

  it('renders missing and unknown results without merging same-name jobs', async () => {
    const html = await renderFarmComponent(
      '../printer-detail/HistoryPanel.vue',
      {
        advertised: true,
        printerKey: 'p',
        totals: null,
        jobs: ['', 'future'].map((state, index) => ({
          id: String(index),
          file: 'part.gcode',
          state,
          startedAtMs: 1000,
          durationSeconds: 1,
        })),
        openfarmJobs: [
          {
            id: 'job',
            printerKey: 'p',
            outcome: 'completed',
            filename: 'part.gcode',
            endedAt: 2000,
          },
        ],
      },
    )
    expect(html.match(/part\.gcode/g)).toHaveLength(3)
    expect(html).toContain('Não informado')
    expect(html).toContain('Resultado desconhecido')
    expect(html).toContain('Concluído')
  })

  it('renders only OpenFarm jobs for the selected printer', async () => {
    const html = await renderFarmComponent(
      '../printer-detail/HistoryPanel.vue',
      {
        advertised: true,
        printerKey: 'p2',
        jobs: [],
        totals: null,
        openfarmJobs: [
          {
            id: '1',
            printerKey: 'p1',
            outcome: 'completed',
            filename: 'old.gcode',
            endedAt: 1,
          },
          {
            id: '2',
            printerKey: 'p2',
            outcome: 'failed',
            filename: 'current.gcode',
            endedAt: 2,
          },
        ],
      },
    )
    expect(html).toContain('current.gcode')
    expect(html).not.toContain('old.gcode')
    const switched = await renderFarmComponent(
      '../printer-detail/HistoryPanel.vue',
      {
        advertised: true,
        printerKey: 'p1',
        jobs: [],
        totals: null,
        openfarmJobs: [
          {
            id: '1',
            printerKey: 'p1',
            outcome: 'completed',
            filename: 'old.gcode',
            endedAt: 1,
          },
          {
            id: '2',
            printerKey: 'p2',
            outcome: 'failed',
            filename: 'current.gcode',
            endedAt: 2,
          },
        ],
      },
    )
    expect(switched).toContain('old.gcode')
    expect(switched).not.toContain('current.gcode')
  })
})

describe('spool consumption history', () => {
  const record = {
    id: '00000000-0000-0000-0000-000000000003',
    printerId: '00000000-0000-0000-0000-000000000001',
    spoolId: 4,
    jobId: null,
    grams: 12.5,
    source: 'manual',
    createdAt: 1000,
  }

  it('keeps genuine records separate and rejects malformed or mismatched records', async () => {
    const { parseUsageHistory } =
      await import('../../../apps/farm/app/components/printer-detail/history-view.ts')
    expect(
      parseUsageHistory(
        { records: [record] },
        '00000000-0000-0000-0000-000000000001',
      ),
    ).toEqual([record])
    expect(
      parseUsageHistory(
        { records: [{ ...record, grams: '12.5' }] },
        '00000000-0000-0000-0000-000000000001',
      ),
    ).toBeNull()
    expect(
      parseUsageHistory(
        { records: [record] },
        '00000000-0000-0000-0000-000000000002',
      ),
    ).toBeNull()
    expect(
      parseUsageHistory({}, '00000000-0000-0000-0000-000000000001'),
    ).toBeNull()
    expect(
      parseUsageHistory(
        { records: [] },
        '00000000-0000-0000-0000-000000000001',
      ),
    ).toEqual([])
  })

  it('publishes only a validated response for the requested assignment', async () => {
    const { createUsageHistoryLoader } =
      await import('../../../apps/farm/app/components/printer-detail/history-view.ts')
    const states: unknown[] = []
    const loader = createUsageHistoryLoader(
      async () => ({ records: [record] }),
      (state) => states.push(state),
    )
    await loader.load('00000000-0000-0000-0000-000000000004', record.printerId)
    expect(states).toEqual([
      { kind: 'unavailable' },
      { kind: 'loading' },
      { kind: 'ready', records: [record] },
    ])
    const invalid: string[] = []
    const bad = createUsageHistoryLoader(
      async () => ({ records: [{ ...record, grams: null }] }),
      (state) => invalid.push(state.kind),
    )
    await bad.load('00000000-0000-0000-0000-000000000004', record.printerId)
    expect(invalid).toEqual(['unavailable', 'loading', 'error'])
  })

  it('clears on identity changes and ignores a late response even when abort is ignored', async () => {
    const { createUsageHistoryLoader } =
      await import('../../../apps/farm/app/components/printer-detail/history-view.ts')
    const states: string[] = []
    let finish: ((value: unknown) => void) | undefined
    let signal: AbortSignal | undefined
    const loader = createUsageHistoryLoader(
      (_farm, _printer, activeSignal) =>
        new Promise((resolve) => {
          signal = activeSignal
          finish = resolve
        }),
      (state) => states.push(state.kind),
    )
    const stale = loader.load(
      '00000000-0000-0000-0000-000000000004',
      '00000000-0000-0000-0000-000000000001',
    )
    await loader.load(undefined, undefined)
    expect(signal?.aborted).toBe(true)
    finish?.({ records: [record] })
    await stale
    expect(states).toEqual(['unavailable', 'loading', 'unavailable'])
  })

  it('retains the new printer response when the old request finishes late', async () => {
    const { createUsageHistoryLoader } =
      await import('../../../apps/farm/app/components/printer-detail/history-view.ts')
    const states: unknown[] = []
    let finishOld: ((value: unknown) => void) | undefined
    const newRecord = {
      ...record,
      id: '00000000-0000-0000-0000-000000000005',
      printerId: '00000000-0000-0000-0000-000000000002',
    }
    const loader = createUsageHistoryLoader(
      (_farm, printer) =>
        printer === record.printerId
          ? new Promise((resolve) => {
              finishOld = resolve
            })
          : Promise.resolve({ records: [newRecord] }),
      (state) => states.push(state),
    )
    const old = loader.load(
      '00000000-0000-0000-0000-000000000004',
      record.printerId,
    )
    await loader.load(
      '00000000-0000-0000-0000-000000000004',
      newRecord.printerId,
    )
    finishOld?.({ records: [record] })
    await old
    expect(states.at(-1)).toEqual({ kind: 'ready', records: [newRecord] })
  })

  it('reports unavailable and unauthorized requests without retaining old data', async () => {
    const { createUsageHistoryLoader } =
      await import('../../../apps/farm/app/components/printer-detail/history-view.ts')
    const states: string[] = []
    const loader = createUsageHistoryLoader(
      async () => {
        throw Error('403')
      },
      (state) => states.push(state.kind),
    )
    await loader.load(
      '00000000-0000-0000-0000-000000000004',
      '00000000-0000-0000-0000-000000000001',
    )
    expect(states).toEqual(['unavailable', 'loading', 'error'])
  })
})
