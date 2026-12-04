import { beforeEach, describe, expect, test, vi } from 'vitest'

// Pure fake logger: records raw fields with no redaction, so any leak is visible.
const calls = vi.hoisted(() => [] as { msg: string; fields: unknown }[])
vi.mock('@open3dfarmmanager/shared', () => ({
  createLogger: () => ({
    error: (msg: string, fields?: unknown) => calls.push({ msg, fields }),
  }),
}))

const { logUnhandledError } =
  await import('../../apps/farm/server/utils/log-unhandled-error.ts')

const SECRET = 'lgcy_SYNTHETICsecret0123456789'

function credentialError(status = 500) {
  return Object.assign(
    new Error(
      `upstream failed for https://farm.example/spoolman/${SECRET}/api/v1/spool`,
    ),
    { statusCode: status, url: `/spoolman/${SECRET}/api/v1/spool` },
  )
}

function serialized() {
  return JSON.stringify(calls, (_k, v) =>
    v instanceof Error ? { ...v, message: v.message, stack: v.stack } : v,
  )
}

beforeEach(() => {
  calls.length = 0
})

describe('legacy mount error-log redaction boundaries', () => {
  test.each([
    `/spoolman/${SECRET}/api/v1/spool`,
    `//spoolman/${SECRET}/api/v1/spool`,
    `///spoolman/${SECRET}`,
    `//spoolman/${SECRET}/api/v1/spool?token=${SECRET}`,
  ])('omits raw error and logs a fixed redacted path for %s', (path) => {
    expect(() => logUnhandledError(credentialError(), { path })).not.toThrow()
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual({
      msg: 'unhandled-error',
      fields: { path: '/spoolman/<redacted>', status: 500 },
    })
    expect(serialized()).not.toContain(SECRET)
  })

  test('non-numeric status on a legacy path still omits the error', () => {
    const err = Object.assign(new Error(`bad ${SECRET}`), { statusCode: 'x' })
    logUnhandledError(err, { path: `//spoolman/${SECRET}` })
    expect(calls).toEqual([
      {
        msg: 'unhandled-error',
        fields: { path: '/spoolman/<redacted>', status: undefined },
      },
    ])
    expect(serialized()).not.toContain(SECRET)
  })

  test('below-500 legacy errors are skipped entirely', () => {
    logUnhandledError(credentialError(404), { path: `//spoolman/${SECRET}` })
    logUnhandledError(credentialError(499), { path: `/spoolman/${SECRET}` })
    expect(calls).toHaveLength(0)
  })

  test('non-legacy paths keep normal diagnostics without the query', () => {
    const err = Object.assign(new Error('boom'), { statusCode: 503 })
    logUnhandledError(err, { path: '/api/spoolmanager/x?k=v' })
    logUnhandledError(err, { path: '/api/x/spoolman/y' })
    expect(calls).toEqual([
      {
        msg: 'unhandled-error',
        fields: { path: '/api/spoolmanager/x', error: err },
      },
      {
        msg: 'unhandled-error',
        fields: { path: '/api/x/spoolman/y', error: err },
      },
    ])
  })

  test('hostile path values never throw', () => {
    const hostile = {
      toString() {
        throw new Error(SECRET)
      },
    }
    expect(() =>
      logUnhandledError(credentialError(), { path: hostile }),
    ).not.toThrow()
    expect(serialized()).not.toContain(SECRET)
  })
})
