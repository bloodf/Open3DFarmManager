import { describe, expect, it } from 'vitest'
import {
  decodePrinterDetailFrame,
  encodePrinterDetailFrames,
  PrinterDetailStreamUpdate,
} from '../../packages/farm-protocol/src/printer-detail-stream.ts'
import {
  temperatureText,
  powerText,
} from '../../apps/farm/app/utils/printer-detail-view.ts'
import { formatDuration } from '../../apps/farm/app/utils/ui-format.ts'
import { printStatusEta } from '../../apps/farm/app/components/printer-detail/print-status-eta.ts'

const frame = {
  v: 1,
  t: 'detail.update',
  printerKey: 'printer-a',
  seq: 0,
  capabilities: ['heaters'],
  detail: {
    heaters: [{ name: 'bed', temperature: 30 }],
    print: { state: 'printing', message: '' },
  },
}

const roundTrip = (value: unknown) => {
  const wires = encodePrinterDetailFrames(value, 'transfer-a')
  expect(wires).toHaveLength(1)
  return decodePrinterDetailFrame(wires[0] ?? '')
}

describe('optional printer detail stream measurements', () => {
  it('round trips literal omissions without adding properties', () => {
    expect(roundTrip(frame)).toEqual(frame)
  })

  it('round trips measured numeric zero unchanged', () => {
    const measured = {
      ...frame,
      detail: {
        heaters: [{ name: 'bed', temperature: 0, target: 0, power: 0 }],
        print: { state: 'printing', message: '', elapsedSeconds: 0 },
      },
    }
    expect(roundTrip(measured)).toEqual(measured)
  })

  it.each([
    { target: null },
    { target: NaN },
    { target: Infinity },
    { target: -Infinity },
    { target: '0' },
    { power: null },
    { power: NaN },
    { power: Infinity },
    { power: -Infinity },
    { power: 2 },
    { availability: 'unknown' },
  ])('rejects invalid heater fields %j', (fields) => {
    expect(
      PrinterDetailStreamUpdate.safeParse({
        ...frame,
        detail: { heaters: [{ name: 'bed', temperature: 30, ...fields }] },
      }).success,
    ).toBe(false)
  })

  it.each([
    { elapsedSeconds: null },
    { elapsedSeconds: NaN },
    { elapsedSeconds: Infinity },
    { elapsedSeconds: -Infinity },
    { elapsedSeconds: -1 },
    { elapsedSeconds: '0' },
    { availability: 'unknown' },
  ])('rejects invalid print fields %j', (fields) => {
    expect(
      PrinterDetailStreamUpdate.safeParse({
        ...frame,
        detail: { print: { state: 'printing', message: '', ...fields } },
      }).success,
    ).toBe(false)
  })

  it('distinguishes unavailable display values from measured zero', () => {
    expect(temperatureText(undefined)).toBe('Indisponível')
    expect(powerText(undefined)).toBe('Indisponível')
    expect(temperatureText(0)).toBe('0 °C')
    expect(powerText(0)).toBe('0 %')
    expect(formatDuration(0, 'second')).toBe('0 h 0 min 0 s')
    expect(formatDuration(undefined, 'second')).toBeUndefined()
    expect(printStatusEta({ elapsed: NaN, progress: 0.5 })).toEqual({
      file: null,
      slicer: null,
      filament: null,
    })
  })
})
