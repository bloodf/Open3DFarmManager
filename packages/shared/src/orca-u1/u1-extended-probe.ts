// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import {
  observeU1ExtendedStatus,
  type ExtendedStatus,
} from './u1-extended-settings'

/** Request description only; callers remain responsible for transport and authorization. */
export const U1_EXTENDED_PROBE_REQUEST = {
  method: 'GET',
  path: '/firmware-config/api/status',
  timeoutSeconds: 3,
} as const

export type U1ExtendedProbeObservation =
  | { kind: 'response'; contentType: string | null; body: Uint8Array }
  | { kind: 'printer-error'; status: number | null }
  | { kind: 'os-error' }

/** Classify an already observed probe without issuing a request or retry. */
export function observeU1ExtendedProbe(
  observation: U1ExtendedProbeObservation,
): ExtendedStatus {
  if (observation.kind === 'printer-error')
    return {
      status: null,
      conclusive: observation.status !== null && observation.status < 500,
    }
  if (observation.kind === 'os-error')
    return { status: null, conclusive: false }
  const contentType = observation.contentType ?? ''
  if (!contentType.includes('json')) return { status: null, conclusive: true }
  try {
    const body = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    }).decode(observation.body)
    return observeU1ExtendedStatus({
      kind: 'http',
      status: 200,
      contentType,
      body,
    })
  } catch {
    return { status: null, conclusive: false }
  }
}
