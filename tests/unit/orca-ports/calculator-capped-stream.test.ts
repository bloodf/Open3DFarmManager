// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc
import { describe, expect, it } from 'vitest'
import { readCappedStream } from '../../../packages/shared/src/orca-calculator/calculator-capped-stream.ts'

describe('calculator capped stream', () => {
  it('combines chunks up to the exact cap and ends on EOF', () => {
    expect(
      readCappedStream({
        cap: 3,
        end: 5,
        events: [
          { kind: 'chunk', at: 4, bytes: new Uint8Array([1, 2]) },
          { kind: 'chunk', at: 5, bytes: new Uint8Array([3]) },
          { kind: 'chunk', at: 5, bytes: new Uint8Array() },
        ],
      }),
    ).toEqual({ kind: 'complete', bytes: new Uint8Array([1, 2, 3]) })
  })

  it('rejects the first chunk that exceeds the cap', () => {
    expect(
      readCappedStream({
        cap: 3,
        end: 5,
        events: [
          { kind: 'chunk', at: 0, bytes: new Uint8Array([1, 2]) },
          { kind: 'chunk', at: 0, bytes: new Uint8Array([3, 4]) },
        ],
      }),
    ).toEqual({ kind: 'error', code: 'too_large', detail: 'response' })
  })

  it('checks the deadline before each read, including the EOF read', () => {
    expect(
      readCappedStream({
        cap: 3,
        end: 5,
        events: [
          { kind: 'chunk', at: 5, bytes: new Uint8Array([1]) },
          { kind: 'chunk', at: 6, bytes: new Uint8Array() },
        ],
      }),
    ).toEqual({ kind: 'error', code: 'timeout', detail: 'deadline' })
  })

  it('distinguishes incomplete input, read errors and invalid boundaries', () => {
    expect(
      readCappedStream({
        cap: 1,
        end: 5,
        events: [{ kind: 'chunk', at: 0, bytes: new Uint8Array([1]) }],
      }),
    ).toEqual({ kind: 'incomplete' })
    expect(
      readCappedStream({
        cap: 1,
        end: 5,
        events: [{ kind: 'error', at: 0, detail: 'closed' }],
      }),
    ).toEqual({ kind: 'error', code: 'read_error', detail: 'closed' })
    expect(readCappedStream({ cap: -1, end: 5, events: [] })).toEqual({
      kind: 'error',
      code: 'invalid_input',
      detail: 'cap, deadline or events',
    })
    expect(
      readCappedStream({
        cap: 1,
        end: 5,
        events: [{ kind: 'chunk', at: 0, bytes: new Uint8Array(65537) }],
      }),
    ).toEqual({ kind: 'error', code: 'invalid_input', detail: 'event' })
  })
  it('accepts empty EOF at cap zero and ignores later events', () => {
    expect(
      readCappedStream({
        cap: 0,
        end: 5,
        events: [
          { kind: 'chunk', at: 0, bytes: new Uint8Array() },
          { kind: 'error', at: 6, detail: 'ignored' },
        ],
      }),
    ).toEqual({ kind: 'complete', bytes: new Uint8Array() })
    expect(
      readCappedStream({
        cap: 0,
        end: 5,
        events: [{ kind: 'chunk', at: 0, bytes: new Uint8Array([1]) }],
      }),
    ).toEqual({ kind: 'error', code: 'too_large', detail: 'response' })
  })

  it('returns a reader error after a successful chunk without changing the input', () => {
    const bytes = new Uint8Array([3, 1, 2])
    const events = [
      { kind: 'chunk' as const, at: 0, bytes },
      { kind: 'error' as const, at: 1, detail: 'closed' },
    ]
    expect(readCappedStream({ cap: 3, end: 5, events })).toEqual({
      kind: 'error',
      code: 'read_error',
      detail: 'closed',
    })
    expect(events[0]?.bytes).toBe(bytes)
    expect(bytes).toEqual(new Uint8Array([3, 1, 2]))
  })

  it('rejects malformed event types and chunk values', () => {
    const malformed = [
      { kind: 'chunk', at: 0, bytes: [1] },
      { kind: 'other', at: 0 },
    ]
    for (const event of malformed) {
      expect(
        readCappedStream({
          cap: 1,
          end: 5,
          events: [event] as unknown as Parameters<
            typeof readCappedStream
          >[0]['events'],
        }),
      ).toEqual({ kind: 'error', code: 'invalid_input', detail: 'event' })
    }
  })
})
