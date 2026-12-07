import { MAX_PAUSE_CHANNEL_SEQUENCE } from '../../../../../packages/farm-protocol/src/pause-channel.ts'
import { MAX_REPLAY_RECOVERY_WIRE_BYTES } from '../../../../../packages/farm-protocol/src/replay-recovery.ts'
import type { RecoveryTransport } from '../replay-recovery-controller'

/**
 * The only recovery transport that can replace the unsupported one: the real
 * `recovery-v1` data channel the Connector created for a mutually opted-in
 * peer. It adds no matching engine, no correlation state and no retry: the
 * parent controller still owns the sequence, correlation, one-pending, eight
 * reads, five-second and close budgets. Its own close and error only end this
 * channel, never the pause session.
 */
export function createRecoveryChannelTransport(input: {
  channel: RTCDataChannel
  /** Transport id of the current control binding. */
  transportId: () => string
  /** Opt-in and admission of the current peer, re-evaluated per use. */
  available: () => boolean
  onSent?: (wire: string) => void
  onReceived?: (wire: unknown) => void
}): RecoveryTransport {
  const listeners = new Set<(wire: unknown) => void>()
  const encoder = new TextEncoder()
  let sequence = 0
  let ended = false
  const negotiated = () =>
    !ended && input.channel.readyState === 'open' && input.available()
  const end = () => {
    ended = true
  }
  input.channel.onmessage = (event) => {
    // An ended channel delivers nothing more, and never resends.
    if (ended) return
    input.onReceived?.(event.data)
    for (const listener of [...listeners]) {
      try {
        listener(event.data)
      } catch {
        // One listener never affects the channel or another listener.
      }
    }
  }
  input.channel.onclose = end
  input.channel.onerror = () => {
    end()
    try {
      input.channel.close()
    } catch {
      // Already gone; this channel owns only its own lifetime.
    }
  }
  return Object.freeze({
    negotiated,
    transportId: () => input.transportId(),
    nextSeq: () => {
      if (!negotiated()) throw new Error('Recovery channel is not negotiated')
      if (sequence > MAX_PAUSE_CHANNEL_SEQUENCE)
        throw new Error('Recovery sequence exhausted')
      return sequence++
    },
    send: (wire: string) => {
      if (!negotiated()) throw new Error('Recovery channel is not negotiated')
      if (
        typeof wire !== 'string' ||
        encoder.encode(wire).byteLength > MAX_REPLAY_RECOVERY_WIRE_BYTES
      )
        throw new Error('Recovery frame exceeds its byte limit')
      input.channel.send(wire)
      input.onSent?.(wire)
    },
    onReply: (listener: (wire: unknown) => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  })
}
