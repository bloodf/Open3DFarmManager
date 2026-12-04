import { describe, expect, it } from 'vitest'
import {
  outputInteger,
  showOutput,
} from '../../../apps/farm/app/utils/orca-output-actions/readout.ts'

describe('output readout and range', () => {
  it('shows finite readings and marks unknown readings', () => {
    expect([
      showOutput(0),
      showOutput(42.6),
      showOutput(null),
      showOutput(Infinity),
      showOutput(NaN),
    ]).toEqual(['0', '43', '—', '—', '—'])
  })
  it('accepts only finite integers within each supported range', () => {
    expect(
      ['0', '100', '101', '-1', '1.5', '', 'Infinity'].map((value) =>
        outputInteger(value, 0, 100),
      ),
    ).toEqual([0, 100, undefined, undefined, undefined, undefined, undefined])
    expect([
      outputInteger('255', 0, 255),
      outputInteger('256', 0, 255),
    ]).toEqual([255, undefined])
  })
})
