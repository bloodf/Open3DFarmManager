// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/rfid.py
import { expect, test } from 'vitest'
import {
  classifyUsageApplication,
  describeSpoolmanError,
} from '../../../packages/shared/src/orca-spooler/usage-application-evidence.ts'

test('classifies caller-observed usage outcomes without collapsing uncertainty', () => {
  expect(classifyUsageApplication({ kind: 'success' })).toBe('applied')
  expect(
    classifyUsageApplication({
      kind: 'failure',
      failure: { kind: 'not-sent' },
    }),
  ).toBe('refused')
  for (const status of [-1, 0, 400, 499]) {
    expect(
      classifyUsageApplication({
        kind: 'failure',
        failure: { kind: 'http', status },
      }),
    ).toBe('refused')
  }
  for (const status of [500, 501, 999]) {
    expect(
      classifyUsageApplication({
        kind: 'failure',
        failure: { kind: 'http', status },
      }),
    ).toBe('uncertain')
  }
  expect(
    classifyUsageApplication({
      kind: 'failure',
      failure: { kind: 'url', reason: 'connection-refused' },
    }),
  ).toBe('refused')
  expect(
    classifyUsageApplication({
      kind: 'failure',
      failure: { kind: 'url', reason: 'name-resolution' },
    }),
  ).toBe('refused')
  expect(
    classifyUsageApplication({
      kind: 'failure',
      failure: { kind: 'url', reason: 'other' },
    }),
  ).toBe('uncertain')
  expect(
    classifyUsageApplication({ kind: 'failure', failure: { kind: 'other' } }),
  ).toBe('uncertain')
})

test('retains upstream error presentation branches and their evidence', () => {
  expect(describeSpoolmanError({ kind: 'http', status: 500 })).toEqual({
    kind: 'http',
    status: 500,
  })
  expect(describeSpoolmanError({ kind: 'os' })).toEqual({ kind: 'unreachable' })
  expect(describeSpoolmanError({ kind: 'runtime', message: '' })).toEqual({
    kind: 'refusal',
    message: '',
  })
  expect(describeSpoolmanError({ kind: 'other' })).toEqual({
    kind: 'unexpected',
  })
})
