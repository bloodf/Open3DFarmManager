import { expect, it } from 'vitest'
import {
  decodeBambuReport,
  MAX_BAMBU_FRAME_BYTES,
} from '../../packages/connector/src/bambu/report.ts'
import { buildBambuConsoleLine } from '../../packages/connector/src/bambu/printer-detail.ts'

it.each([
  [12, 720],
  ['12', 720],
  [0, 0],
  ['0', 0],
  ['1.5', 90],
])('converts qualified remaining minutes %j', (value, seconds) => {
  expect(
    decodeBambuReport({ print: { mc_remaining_time: value } }),
  ).toMatchObject({
    kind: 'observation',
    estimatedRemainingSeconds: seconds,
  })
})

it.each([
  undefined,
  null,
  '',
  ' ',
  '12junk',
  '0x10',
  '-1',
  'NaN',
  'Infinity',
  '9'.repeat(400),
  '0'.repeat(16385),
])('does not invent remaining time from %j', (value) => {
  const result = decodeBambuReport({ print: { mc_remaining_time: value } })
  expect(result).not.toHaveProperty('estimatedRemainingSeconds')
})

it('retains wire frame and string limits for textual time', () => {
  const oversized = JSON.stringify({
    print: { mc_remaining_time: 'é'.repeat(MAX_BAMBU_FRAME_BYTES) },
  })
  expect(decodeBambuReport(oversized)).toMatchObject({
    kind: 'invalid',
    reason: 'frame_too_large',
  })
  expect(
    decodeBambuReport(
      JSON.stringify({ print: { mc_remaining_time: '0'.repeat(16385) } }),
    ).kind,
  ).toBe('invalid')
})

it('keeps console commands refused for SLICING', () => {
  expect(() => buildBambuConsoleLine('G28', 'SLICING')).toThrow()
  expect(() => buildBambuConsoleLine('M105', 'SLICING')).toThrow()
})
