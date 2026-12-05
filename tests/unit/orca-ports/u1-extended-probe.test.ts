// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { describe, expect, it } from 'vitest'
import {
  observeU1ExtendedProbe,
  U1_EXTENDED_PROBE_REQUEST,
} from '../../../packages/shared/src/orca-u1/u1-extended-probe'

const bytes = (body: string) => new TextEncoder().encode(body)

describe('U1 extended probe', () => {
  it('describes the upstream request', () => {
    expect(U1_EXTENDED_PROBE_REQUEST).toEqual({
      method: 'GET',
      path: '/firmware-config/api/status',
      timeoutSeconds: 3,
    })
  })
  it('returns object status and rejects other JSON values and malformed answers', () => {
    expect(
      observeU1ExtendedProbe({
        kind: 'response',
        contentType: 'application/json',
        body: bytes('{"version":"v2","enabled":true}'),
      }),
    ).toEqual({ status: { version: 'v2', enabled: true }, conclusive: true })
    for (const body of ['null', '[]', '42', '"status"', '{', '\ufeff{}']) {
      expect(
        observeU1ExtendedProbe({
          kind: 'response',
          contentType: 'application/json',
          body: bytes(body),
        }),
      ).toEqual({ status: null, conclusive: false })
    }
    expect(
      observeU1ExtendedProbe({
        kind: 'response',
        contentType: 'application/json',
        body: new Uint8Array([0xff]),
      }),
    ).toEqual({ status: null, conclusive: false })
  })
  it('treats non-json responses as conclusive even with invalid bytes', () => {
    for (const contentType of [null, 'text/html', 'application/JSON']) {
      expect(
        observeU1ExtendedProbe({
          kind: 'response',
          contentType,
          body: new Uint8Array([0xff]),
        }),
      ).toEqual({ status: null, conclusive: true })
    }
  })
  it('classifies errors at the upstream 500 boundary', () => {
    for (const [status, conclusive] of [
      [null, false],
      [404, true],
      [499, true],
      [500, false],
      [503, false],
    ] as const) {
      expect(observeU1ExtendedProbe({ kind: 'printer-error', status })).toEqual(
        { status: null, conclusive },
      )
    }
    expect(observeU1ExtendedProbe({ kind: 'os-error' })).toEqual({
      status: null,
      conclusive: false,
    })
  })
})
