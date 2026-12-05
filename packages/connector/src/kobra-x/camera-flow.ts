// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

export const CAMERA_MAX_FRAME = 4 * 1024 * 1024
export const CAMERA_ACK_TIMEOUT = 5
export const CAMERA_MAX_UNACKED = 30

/** Incrementally split JPEG frames. The limit applies to incomplete frames only. */
export function feedCameraFrames(
  buffer: Uint8Array,
  chunk: Uint8Array,
  limit = CAMERA_MAX_FRAME,
): { buffer: Uint8Array; frames: Uint8Array[] } {
  let data = new Uint8Array(buffer.length + chunk.length)
  data.set(buffer)
  data.set(chunk, buffer.length)
  const frames: Uint8Array[] = []
  for (;;) {
    let start = -1
    for (let i = 0; i + 1 < data.length; i++) {
      if (data[i] === 0xff && data[i + 1] === 0xd8) {
        start = i
        break
      }
    }
    if (start < 0)
      return {
        buffer: data.at(-1) === 0xff ? data.slice(-1) : new Uint8Array(),
        frames,
      }
    let end = -1
    for (let i = start + 2; i + 1 < data.length; i++) {
      if (data[i] === 0xff && data[i + 1] === 0xd9) {
        end = i
        break
      }
    }
    if (end < 0)
      return {
        buffer:
          data.length - start <= limit ? data.slice(start) : new Uint8Array(),
        frames,
      }
    frames.push(data.slice(start, end + 2))
    data = data.slice(end + 2)
  }
}

export interface CameraDrain {
  rest: Uint8Array
  tail: string
}
/** Consume stderr bytes; finish flushes the final unterminated line. */
export function drainCameraStderr(
  state: CameraDrain,
  chunk: Uint8Array,
  finish = false,
): CameraDrain {
  const data = new Uint8Array(state.rest.length + chunk.length)
  data.set(state.rest)
  data.set(chunk, state.rest.length)
  let start = 0
  let tail = state.tail
  const decoder = new TextDecoder()
  for (let i = 0; i < data.length; i++) {
    if (data[i] === 10) {
      tail = decoder.decode(data.subarray(start, i)).trim() || tail
      start = i + 1
    }
  }
  const rest = data.slice(Math.max(start, data.length - 4096))
  if (finish)
    return { rest: new Uint8Array(), tail: decoder.decode(rest).trim() || tail }
  return { rest, tail }
}

export interface CameraFrameState {
  latest: Uint8Array | null
  awaiting: boolean
  sentAt: number
}
export function cameraFrameFeed(
  state: CameraFrameState,
  frames: Uint8Array[],
): CameraFrameState {
  return frames.length
    ? { ...state, latest: frames[frames.length - 1]! }
    : state
}
export function cameraFrameAck(state: CameraFrameState): CameraFrameState {
  return { ...state, awaiting: false }
}
export function cameraFrameSend(
  state: CameraFrameState,
  now: number,
): { state: CameraFrameState; frame: Uint8Array | null; wait: number } {
  const due = state.sentAt + 0.2
  const held = state.awaiting && now - state.sentAt < CAMERA_ACK_TIMEOUT
  if (state.latest === null || held || now < due)
    return {
      state,
      frame: null,
      wait: Math.min(state.latest === null || held ? 0.1 : due - now, 0.1),
    }
  return {
    state: { latest: null, awaiting: true, sentAt: now },
    frame: state.latest,
    wait: 0,
  }
}

export type CameraRelayMessage =
  { codec: string; init: Uint8Array } | { data: Uint8Array; key: boolean }
export type CameraRelayEvent =
  | { kind: 'init'; codec: string; init: Uint8Array }
  | { kind: 'fragment'; data: Uint8Array; key: boolean }
export interface CameraRelayState {
  init: Extract<CameraRelayMessage, { codec: string }> | null
  unacked: number
  skipping: boolean
  ackedAt: number
}
export function cameraRelayAck(
  state: CameraRelayState,
  now: number,
): CameraRelayState {
  return { ...state, unacked: Math.max(0, state.unacked - 1), ackedAt: now }
}
export function cameraRelayResendInit(
  state: CameraRelayState,
  stopped: boolean,
): { state: CameraRelayState; message: CameraRelayMessage | null } {
  if (state.init === null || stopped) return { state, message: null }
  return {
    state: { ...state, unacked: 0, skipping: false },
    message: state.init,
  }
}
export function cameraRelayFeed(
  state: CameraRelayState,
  event: CameraRelayEvent,
  now: number,
): { state: CameraRelayState; message: CameraRelayMessage | null } {
  if (event.kind === 'init') {
    const init = { codec: event.codec, init: event.init }
    return {
      state: { ...state, init, unacked: 0, skipping: false },
      message: init,
    }
  }
  let unacked = state.unacked
  if (unacked && now - state.ackedAt > CAMERA_ACK_TIMEOUT) unacked = 0
  if (unacked >= CAMERA_MAX_UNACKED || (state.skipping && !event.key))
    return { state: { ...state, unacked, skipping: true }, message: null }
  return {
    state: {
      ...state,
      unacked: unacked + 1,
      skipping: false,
      ackedAt: unacked ? state.ackedAt : now,
    },
    message: { data: event.data, key: event.key },
  }
}
