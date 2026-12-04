import { describe, expect, test, vi } from 'vitest'
import {
  replayWithRequestedAudit,
  type ReplayAuditFetch,
} from '../../apps/farm/app/utils/library-replay-audit.ts'
import type { ReplayResult } from '../../apps/farm/app/utils/replay-view.ts'

const farmId = '11111111-1111-4111-8111-111111111111'
const printerAssignmentId = '22222222-2222-4222-8222-222222222222'
const versionId = '33333333-3333-4333-8333-333333333333'
const requestId = '44444444-4444-4444-8444-444444444444'
const sha256 = 'a'.repeat(64)
const source = {
  version: {
    id: versionId,
    sha256,
    plateCount: 2,
    deletedAt: null,
    purgedAt: null,
  },
}
const receipt = {
  requestId,
  versionId,
  sha256,
  printerAssignmentId,
  plate: 2,
  outcome: 'requested',
}
function setup(options: { legacy?: boolean; outcome?: ReplayResult } = {}) {
  const fetch = vi
    .fn<ReplayAuditFetch>()
    .mockResolvedValueOnce(source)
    .mockResolvedValueOnce(receipt)
  const run = vi.fn(
    async () =>
      options.outcome ?? ({ outcome: 'applied' } satisfies ReplayResult),
  )
  const current = vi.fn(() => true)
  const input = {
    farmId,
    printerAssignmentId,
    ...(options.legacy ? {} : { versionId }),
    args: { sha256, plate: 2 },
    current,
    fetch,
    run,
  }
  return { input, fetch, run, current }
}

describe('requested intent before existing replay dispatch', () => {
  test.each([false, true])(
    'resolves exact source then posts one bounded intent, legacy=%s',
    async (legacy) => {
      const { input, fetch, run } = setup({ legacy })
      expect(await replayWithRequestedAudit(input)).toEqual({
        outcome: 'applied',
      })
      expect(fetch.mock.calls).toEqual([
        [
          `/api/farms/${farmId}/library/${legacy ? `replay-source?sha256=${sha256}` : `versions/${versionId}`}`,
          { method: 'GET', retry: 0, timeout: 5000, cache: 'no-store' },
        ],
        [
          `/api/farms/${farmId}/library/replay-requests`,
          {
            method: 'POST',
            retry: 0,
            timeout: 5000,
            cache: 'no-store',
            body: { versionId, sha256, printerAssignmentId, plate: 2 },
          },
        ],
      ])
      expect(run).toHaveBeenCalledExactlyOnceWith({ sha256, plate: 2 })
      expect(fetch.mock.invocationCallOrder[1]).toBeLessThan(
        run.mock.invocationCallOrder[0]!,
      )
    },
  )
  test('a lost POST response never runs or retries, even if the row may have persisted', async () => {
    const { input, fetch, run } = setup()
    fetch
      .mockReset()
      .mockResolvedValueOnce(source)
      .mockRejectedValueOnce(new Error('timeout after commit'))
    expect(await replayWithRequestedAudit(input)).toMatchObject({
      outcome: 'not-sent',
      code: 'library-unavailable',
    })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(run).not.toHaveBeenCalled()
  })
  test.each([
    null,
    {},
    { ...receipt, outcome: 'accepted' },
    { ...receipt, requestId: 'invalid' },
    { ...receipt, versionId: farmId },
    { ...receipt, sha256: 'b'.repeat(64) },
    { ...receipt, printerAssignmentId: farmId },
    { ...receipt, plate: 1 },
  ])('a malformed or mismatched receipt never runs: %j', async (value) => {
    const { input, fetch, run } = setup()
    fetch.mockReset().mockResolvedValueOnce(source).mockResolvedValueOnce(value)
    expect(await replayWithRequestedAudit(input)).toMatchObject({
      outcome: 'not-sent',
      code: 'library-unavailable',
    })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(run).not.toHaveBeenCalled()
  })
  test.each([401, 403, 404, 503])(
    'a refused POST %s never runs or retries',
    async (status) => {
      const { input, fetch, run } = setup()
      fetch
        .mockReset()
        .mockResolvedValueOnce(source)
        .mockRejectedValueOnce({ status })
      expect(await replayWithRequestedAudit(input)).toMatchObject({
        outcome: 'not-sent',
      })
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(run).not.toHaveBeenCalled()
    },
  )
  test.each([
    { ...source.version, id: farmId },
    { ...source.version, sha256: 'b'.repeat(64) },
    { ...source.version, deletedAt: 1 },
    { ...source.version, purgedAt: 1 },
    { ...source.version, plateCount: 1 },
  ])('invalid source never posts or runs: %j', async (version) => {
    const { input, fetch, run } = setup()
    fetch.mockReset().mockResolvedValueOnce({ version })
    expect(await replayWithRequestedAudit(input)).toEqual({
      outcome: 'not-sent',
      code: 'stale-selection',
    })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(run).not.toHaveBeenCalled()
  })
  test('missing explicit version never switches to a different version', async () => {
    const { input, fetch, run } = setup()
    fetch.mockReset().mockRejectedValueOnce({ statusCode: 404 })
    expect(await replayWithRequestedAudit(input)).toEqual({
      outcome: 'not-sent',
      code: 'stale-selection',
    })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(run).not.toHaveBeenCalled()
  })
  test.each(['before', 'source', 'receipt', 'dispatch'])(
    'stale context at %s never runs',
    async (stage) => {
      const { input, fetch, run, current } = setup()
      let selected = stage !== 'before'
      current.mockImplementation(() => selected)
      if (stage === 'source')
        fetch.mockReset().mockImplementationOnce(async () => {
          selected = false
          return source
        })
      if (stage === 'receipt')
        fetch
          .mockReset()
          .mockResolvedValueOnce(source)
          .mockImplementationOnce(async () => {
            selected = false
            return receipt
          })
      if (stage === 'dispatch')
        current
          .mockReturnValueOnce(true)
          .mockReturnValueOnce(true)
          .mockReturnValueOnce(true)
          .mockReturnValueOnce(true)
          .mockReturnValue(false)
      expect(await replayWithRequestedAudit(input)).toEqual({
        outcome: 'not-sent',
        code: 'stale-selection',
      })
      expect(run).not.toHaveBeenCalled()
      expect(fetch).toHaveBeenCalledTimes(
        stage === 'before' ? 0 : stage === 'source' ? 1 : 2,
      )
    },
  )
  test('the args snapshot survives caller mutation and omitted plate records plate one', async () => {
    const { input, fetch, run } = setup()
    const args = { sha256, ams_mapping: [1] }
    fetch
      .mockReset()
      .mockImplementationOnce(async () => {
        args.sha256 = 'b'.repeat(64)
        args.ams_mapping[0] = 9
        return source
      })
      .mockResolvedValueOnce({ ...receipt, plate: 1 })
    await replayWithRequestedAudit({ ...input, args })
    expect(fetch.mock.calls[1]?.[1].body).toEqual({
      versionId,
      sha256,
      printerAssignmentId,
      plate: 1,
    })
    expect(run).toHaveBeenCalledExactlyOnceWith({ sha256, ams_mapping: [1] })
  })
  test('once run starts the exact unknown outcome passes through', async () => {
    const outcome: ReplayResult = {
      outcome: 'outcome-unknown',
      code: 'unchanged',
      reasons: ['existing'],
    }
    const { input, run, fetch } = setup({ outcome })
    expect(await replayWithRequestedAudit(input)).toBe(outcome)
    expect(run).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
