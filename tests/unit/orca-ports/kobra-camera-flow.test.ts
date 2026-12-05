// SPDX-License-Identifier: GPL-3.0-only
// Synthetic fixtures based on bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  cameraFrameAck,
  cameraFrameFeed,
  cameraFrameSend,
  cameraRelayAck,
  cameraRelayFeed,
  cameraRelayResendInit,
  drainCameraStderr,
  feedCameraFrames,
} from '../../../packages/connector/src/kobra-x/camera-flow'

const bytes = (...values: number[]) => new Uint8Array(values)
describe('Kobra camera flow', () => {
  it('splits markers across chunks and applies the limit only to incomplete frames', () => {
    const first = feedCameraFrames(bytes(), bytes(1, 255))
    expect([...first.buffer]).toEqual([255])
    const second = feedCameraFrames(
      first.buffer,
      bytes(216, 2, 255, 217, 255, 216, 3),
      3,
    )
    expect(second.frames.map((frame) => [...frame])).toEqual([
      [255, 216, 2, 255, 217],
    ])
    expect([...second.buffer]).toEqual([255, 216, 3])
    expect([...feedCameraFrames(second.buffer, bytes(4), 3).buffer]).toEqual([])
    expect(
      feedCameraFrames(bytes(), bytes(255, 216, 1, 2, 255, 217), 1).frames,
    ).toHaveLength(1)
  })
  it('drains stderr lines and bounded partial bytes', () => {
    const first = drainCameraStderr(
      { rest: bytes(), tail: '' },
      new TextEncoder().encode('one\n \npar'),
    )
    expect(first.tail).toBe('one')
    expect(
      drainCameraStderr(first, new TextEncoder().encode('t'), true).tail,
    ).toBe('part')
    expect(
      drainCameraStderr({ rest: bytes(), tail: '' }, new Uint8Array(5000)).rest
        .length,
    ).toBe(4096)
  })
  it('keeps the latest frame and observes pacing and lost acknowledgements', () => {
    const state = cameraFrameFeed(
      { latest: null, awaiting: false, sentAt: 0 },
      [bytes(1), bytes(2)],
    )
    expect(cameraFrameSend(state, 0.1).frame).toBeNull()
    const sent = cameraFrameSend(state, 0.2)
    expect(sent.frame).toEqual(bytes(2))
    const pending = cameraFrameFeed(sent.state, [bytes(3)])
    expect(cameraFrameSend(pending, 5.19).frame).toBeNull()
    expect(cameraFrameSend(pending, 5.2).frame).toEqual(bytes(3))
    expect(cameraFrameSend(cameraFrameAck(pending), 0.4).frame).toEqual(
      bytes(3),
    )
  })
  it('drops fragments until a keyframe, expires lost acks, and resends init', () => {
    const initial = { init: null, unacked: 0, skipping: false, ackedAt: 0 }
    const init = cameraRelayFeed(
      initial,
      { kind: 'init', codec: 'avc', init: bytes(1) },
      0,
    )
    expect(init.message).toEqual({ codec: 'avc', init: bytes(1) })
    const full = { ...init.state, unacked: 30, ackedAt: 1 }
    const dropped = cameraRelayFeed(
      full,
      { kind: 'fragment', data: bytes(2), key: true },
      6,
    )
    expect(dropped.message).toBeNull()
    const expired = cameraRelayFeed(
      dropped.state,
      { kind: 'fragment', data: bytes(3), key: false },
      6.01,
    )
    expect(expired.message).toBeNull()
    const key = cameraRelayFeed(
      expired.state,
      { kind: 'fragment', data: bytes(4), key: true },
      6.01,
    )
    expect(key.message).toEqual({ data: bytes(4), key: true })
    expect(cameraRelayAck(key.state, 7).unacked).toBe(0)
    expect(cameraRelayAck(initial, 7).unacked).toBe(0)
    expect(cameraRelayResendInit(full, false)).toEqual({
      state: { ...full, unacked: 0, skipping: false },
      message: init.message,
    })
    expect(cameraRelayResendInit(full, true).message).toBeNull()
    expect(cameraRelayResendInit(initial, false).message).toBeNull()
  })
})
