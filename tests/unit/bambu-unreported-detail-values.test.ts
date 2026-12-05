import { describe, expect, it } from 'vitest'
import { createBambuDetailState } from '../../packages/connector/src/bambu/printer-detail.ts'
import { decodeBambuReport } from '../../packages/connector/src/bambu/report.ts'
import { PrinterDetailStreamUpdate } from '../../packages/farm-protocol/src/printer-detail.ts'

const stateFor = () => createBambuDetailState('printer-a')
const ingest = (state: ReturnType<typeof stateFor>, print: object) =>
  PrinterDetailStreamUpdate.parse(state.ingest(JSON.stringify({ print })))

describe('Bambu unreported detail values', () => {
  it('omits unread targets, power and elapsed while retaining temperatures', () => {
    const frame = ingest(stateFor(), {
      nozzle_temper: 25,
      bed_temper: 30,
      chamber_temper: 32,
      mc_remaining_time: 12,
    })
    expect(frame.detail.heaters).toEqual([
      { name: 'extruder', temperature: 25 },
      { name: 'bed', temperature: 30 },
      { name: 'chamber', temperature: 32 },
    ])
    expect(frame.detail.print).not.toHaveProperty('elapsedSeconds')
    for (const heater of frame.detail.heaters ?? []) {
      expect(heater).not.toHaveProperty('target')
      expect(heater).not.toHaveProperty('power')
    }
  })

  it('preserves measured zero and finite targets', () => {
    expect(
      ingest(stateFor(), {
        nozzle_temper: 0,
        nozzle_target_temper: 0,
        bed_temper: 30,
        bed_target_temper: 60,
      }).detail.heaters,
    ).toEqual([
      { name: 'extruder', temperature: 0, target: 0 },
      { name: 'bed', temperature: 30, target: 60 },
    ])
    expect(
      ingest(stateFor(), {
        nozzle_temper: 25,
        nozzle_target_temper: '0',
      }).detail.heaters,
    ).toEqual([{ name: 'extruder', temperature: 25, target: 0 }])
  })

  it('retains omitted targets across deltas, replaces malformed values and resets', () => {
    const state = stateFor()
    ingest(state, { nozzle_temper: 25, nozzle_target_temper: 210 })
    expect(ingest(state, { nozzle_temper: 26 }).detail.heaters).toEqual([
      { name: 'extruder', temperature: 26, target: 210 },
    ])
    expect(
      ingest(state, { nozzle_target_temper: 'bad' }).detail.heaters,
    ).toEqual([{ name: 'extruder', temperature: 26 }])
    state.reset()
    expect(ingest(state, { nozzle_temper: 27 }).detail.heaters).toEqual([
      { name: 'extruder', temperature: 27 },
    ])
  })

  it.each(['bad', '', null, 'NaN', 'Infinity', '-Infinity'])(
    'omits malformed target %s',
    (target) => {
      expect(
        ingest(stateFor(), {
          nozzle_temper: 25,
          nozzle_target_temper: target,
        }).detail.heaters,
      ).toEqual([{ name: 'extruder', temperature: 25 }])
    },
  )

  it.each([NaN, Infinity, -Infinity])(
    'omits direct nonfinite target %s',
    (target) => {
      const state = stateFor()
      ingest(state, { nozzle_temper: 25 })
      Object.assign(state.print, { nozzle_target_temper: target })
      expect(
        PrinterDetailStreamUpdate.parse(state.frame()).detail.heaters,
      ).toEqual([{ name: 'extruder', temperature: 25 }])
    },
  )

  it('does not invent a heater without its current temperature', () => {
    expect(
      ingest(stateFor(), { nozzle_target_temper: 210 }).detail.heaters,
    ).toEqual([])
  })

  it.each([
    [12, 720],
    [0, 0],
  ])('keeps remaining %s separate from elapsed', (minutes, seconds) => {
    expect(
      ingest(stateFor(), { mc_remaining_time: minutes }).detail.print,
    ).not.toHaveProperty('elapsedSeconds')
    const observation = decodeBambuReport({
      print: { mc_remaining_time: minutes },
    })
    expect(observation.kind).toBe('observation')
    if (observation.kind === 'observation')
      expect(observation.estimatedRemainingSeconds).toBe(seconds)
  })
})
