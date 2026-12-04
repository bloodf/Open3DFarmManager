import { createHash } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import {
  assignmentSetDigest,
  type RtcAssignmentRef,
} from '../../packages/farm-protocol/src/rtc-assignment-set.ts'

const farmId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const agentId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const otherFarmId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const otherAgentId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const first = '11111111-1111-4111-8111-111111111111'
const second = '22222222-2222-4222-8222-222222222222'
const third = '33333333-3333-4333-8333-333333333333'
const scope = { farmId, agentId }

const ref = (
  assignmentId: string,
  printerKey: string,
  agent = agentId,
): RtcAssignmentRef => ({ assignmentId, agentId: agent, printerKey })

/** Deliberately malformed tuples still have to reach the protocol refusal. */
const malformed = (value: unknown): RtcAssignmentRef =>
  value as RtcAssignmentRef

const sha256 = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('base64url')

const canonicalSet = (
  assignments: readonly (readonly [string, string])[],
  farm = farmId,
  agent = agentId,
): string =>
  '{"agent_id":"' +
  agent +
  '","assignments":[' +
  assignments
    .map(
      ([assignmentId, printerKey]) =>
        '{"assignment_id":"' +
        assignmentId +
        '","printer_key":"' +
        printerKey +
        '"}',
    )
    .join(',') +
  '],"domain":"open3dfarmmanager:rtc-assignment-set:v1","farm_id":"' +
  farm +
  '","v":1}'

describe('RTC assignment set canonical ordering', () => {
  test('pins the canonical form and the assignment order of a complete set', async () => {
    const canonical = canonicalSet([
      [first, 'printer-a'],
      [second, 'printer-b'],
    ])
    const result = await assignmentSetDigest(scope, [
      ref(first, 'printer-a'),
      ref(second, 'printer-b'),
    ])
    expect(result.count).toBe(2)
    expect(result.digest).toBe(sha256(canonical))
  })

  test('is independent of the presented order but not of the pairing', async () => {
    const refs = [
      ref(first, 'printer-a'),
      ref(second, 'printer-b'),
      ref(third, 'printer-c'),
    ]
    const forward = await assignmentSetDigest(scope, refs)
    const reversed = await assignmentSetDigest(scope, [...refs].reverse())
    const rotated = await assignmentSetDigest(scope, [
      ...refs.slice(1),
      refs[0]!,
    ])
    expect(forward.count).toBe(3)
    expect(reversed.digest).toBe(forward.digest)
    expect(rotated.digest).toBe(forward.digest)
    // The same identifiers paired with other targets are a different set.
    const repaired = await assignmentSetDigest(scope, [
      ref(first, 'printer-b'),
      ref(second, 'printer-a'),
      ref(third, 'printer-c'),
    ])
    expect(repaired.digest).not.toBe(forward.digest)
  })

  test('keeps every assignment of a set at the supported maximum', async () => {
    const ids = Array.from(
      { length: 16 },
      (_, index) =>
        `${String(index).padStart(8, '0')}-1111-4111-8111-111111111111`,
    )
    const refs = ids.map((assignmentId, index) =>
      ref(assignmentId, `printer-${index}`),
    )
    const base = await assignmentSetDigest(scope, refs)
    expect(base.count).toBe(16)
    const rotated = await assignmentSetDigest(scope, [
      ...refs.slice(7),
      ...refs.slice(0, 7),
    ])
    const reversed = await assignmentSetDigest(scope, [...refs].reverse())
    expect(rotated.digest).toBe(base.digest)
    expect(reversed.digest).toBe(base.digest)
  })

  test('normalizes the assignment identifier before ordering it', async () => {
    const canonical = canonicalSet([
      [first, 'printer-a'],
      [second, 'printer-b'],
    ])
    const lowered = await assignmentSetDigest(scope, [
      ref(first, 'printer-a'),
      ref(second, 'printer-b'),
    ])
    const upper = await assignmentSetDigest(scope, [
      ref(first.toUpperCase(), 'printer-a'),
      ref(second.toUpperCase(), 'printer-b'),
    ])
    expect(upper.digest).toBe(lowered.digest)
    expect(upper.digest).toBe(sha256(canonical))
  })
})

describe('RTC assignment set duplicate refusal', () => {
  test('refuses a repeated identifier that would overwrite another target', async () => {
    await expect(
      assignmentSetDigest(scope, [
        ref(first, 'printer-a'),
        ref(first, 'printer-b'),
      ]),
    ).rejects.toThrow()
    // The repetition is a whole-set property, not an adjacent-pair check.
    await expect(
      assignmentSetDigest(scope, [
        ref(first, 'printer-a'),
        ref(second, 'printer-b'),
        ref(first, 'printer-c'),
      ]),
    ).rejects.toThrow()
  })

  test('refuses a repeated identifier that differs only in case', async () => {
    await expect(
      assignmentSetDigest(scope, [
        ref(first, 'printer-a'),
        ref(first.toUpperCase(), 'printer-b'),
      ]),
    ).rejects.toThrow()
  })

  test('refuses two identifiers that would silently share one printer target', async () => {
    // The duplicated key is separated from its twin by an unrelated entry.
    await expect(
      assignmentSetDigest(scope, [
        ref(first, 'printer-a'),
        ref(second, 'printer-b'),
        ref(third, 'printer-a'),
      ]),
    ).rejects.toThrow()
  })

  test('keeps printer keys that differ only in case as distinct targets', async () => {
    const result = await assignmentSetDigest(scope, [
      ref(first, 'Printer'),
      ref(second, 'printer'),
    ])
    expect(result.count).toBe(2)
  })
})

describe('RTC assignment set scope and target isolation', () => {
  test('separates the farm and the agent scope of the same assignment set', async () => {
    const base = await assignmentSetDigest(scope, [ref(first, 'printer-a')])
    const otherFarm = await assignmentSetDigest(
      { farmId: otherFarmId, agentId },
      [ref(first, 'printer-a')],
    )
    const otherAgent = await assignmentSetDigest(
      { farmId, agentId: otherAgentId },
      [ref(first, 'printer-a', otherAgentId)],
    )
    expect(otherFarm.count).toBe(1)
    expect(otherAgent.count).toBe(1)
    expect(otherFarm.digest).not.toBe(base.digest)
    expect(otherAgent.digest).not.toBe(base.digest)
  })

  test('compares scope and reference identifiers after case folding', async () => {
    const base = await assignmentSetDigest(scope, [ref(first, 'printer-a')])
    const upperScope = await assignmentSetDigest(
      { farmId: farmId.toUpperCase(), agentId: agentId.toUpperCase() },
      [ref(first.toUpperCase(), 'printer-a', agentId.toUpperCase())],
    )
    const upperReference = await assignmentSetDigest(scope, [
      ref(first, 'printer-a', agentId.toUpperCase()),
    ])
    expect(upperScope.digest).toBe(base.digest)
    expect(upperReference.digest).toBe(base.digest)
  })

  test('refuses a foreign agent anywhere in the set', async () => {
    await expect(
      assignmentSetDigest(scope, [
        ref(first, 'printer-a'),
        ref(second, 'printer-b', otherAgentId),
      ]),
    ).rejects.toThrow()
  })

  test('separates a set that grows by one target', async () => {
    const single = await assignmentSetDigest(scope, [ref(first, 'printer-a')])
    const pair = await assignmentSetDigest(scope, [
      ref(first, 'printer-a'),
      ref(second, 'printer-b'),
    ])
    expect(pair.count).toBe(2)
    expect(pair.digest).not.toBe(single.digest)
  })
})

describe('RTC assignment set malformed refusal', () => {
  test('refuses malformed identifiers and tuples', async () => {
    const cases: readonly (readonly [string, unknown])[] = [
      [
        'short identifier',
        { ...ref(first, 'printer-a'), assignmentId: '1'.repeat(35) },
      ],
      [
        'long identifier',
        { ...ref(first, 'printer-a'), assignmentId: '1'.repeat(37) },
      ],
      [
        'identifier without separators',
        { ...ref(first, 'printer-a'), assignmentId: '1'.repeat(36) },
      ],
      [
        'identifier with a non hex digit',
        {
          ...ref(first, 'printer-a'),
          assignmentId: '11111111-1111-4111-8111-11111111111z',
        },
      ],
      [
        'identifier with a reserved variant nibble',
        {
          ...ref(first, 'printer-a'),
          assignmentId: '11111111-1111-4111-1111-111111111111',
        },
      ],
      [
        'missing agent identifier',
        { assignmentId: first, printerKey: 'printer-a' },
      ],
      ['missing printer key', { assignmentId: first, agentId }],
      ['numeric printer key', { ...ref(first, 'printer-a'), printerKey: 7 }],
      ['numeric identifier', { ...ref(first, 'printer-a'), assignmentId: 7 }],
      ['extra tuple property', { ...ref(first, 'printer-a'), extra: true }],
    ]
    for (const [label, value] of cases) {
      await expect(
        assignmentSetDigest(scope, [malformed(value)]),
        `case: ${label}`,
      ).rejects.toThrow()
    }
  })

  test('refuses a candidate set that is not a complete array of tuples', async () => {
    await expect(
      assignmentSetDigest(scope, undefined as unknown as RtcAssignmentRef[]),
    ).rejects.toThrow()
    await expect(
      assignmentSetDigest(scope, {} as unknown as RtcAssignmentRef[]),
    ).rejects.toThrow()
    await expect(
      assignmentSetDigest(scope, 'assignment' as unknown as RtcAssignmentRef[]),
    ).rejects.toThrow()
    await expect(
      assignmentSetDigest(
        scope,
        new Set([ref(first, 'printer-a')]) as unknown as RtcAssignmentRef[],
      ),
    ).rejects.toThrow()
    // A sparse array must not be silently truncated to its defined entries.
    const sparse = new Array<RtcAssignmentRef>(3)
    sparse[0] = ref(first, 'printer-a')
    await expect(assignmentSetDigest(scope, sparse)).rejects.toThrow()
  })

  test('refuses a malformed scope', async () => {
    await expect(
      assignmentSetDigest({ farmId: 'farm', agentId }, [
        ref(first, 'printer-a'),
      ]),
    ).rejects.toThrow()
    await expect(
      assignmentSetDigest({ farmId, agentId: 'agent' }, [
        ref(first, 'printer-a'),
      ]),
    ).rejects.toThrow()
  })

  test('refuses tuple properties smuggled through the prototype chain', async () => {
    const smuggled: Record<string, unknown> = {
      assignmentId: first,
      agentId,
      printerKey: 'printer-a',
    }
    Object.defineProperty(smuggled, '__proto__', {
      value: { printerKey: 'printer-b' },
      enumerable: true,
      configurable: true,
      writable: true,
    })
    await expect(
      assignmentSetDigest(scope, [malformed(smuggled)]),
    ).rejects.toThrow()
  })
})

describe('RTC assignment set printer key boundaries', () => {
  test('keeps every code unit of a key at the supported length', async () => {
    const longest = 'k'.repeat(128)
    const longestResult = await assignmentSetDigest(scope, [
      ref(first, longest),
    ])
    expect(longestResult.count).toBe(1)
    // A longer key is refused instead of being truncated onto a target.
    await expect(
      assignmentSetDigest(scope, [ref(first, `${longest}k`)]),
    ).rejects.toThrow()
    // A shortened key must never share the pin of the full key.
    const shorter = await assignmentSetDigest(scope, [
      ref(first, longest.slice(0, 127)),
    ])
    expect(shorter.digest).not.toBe(longestResult.digest)
  })

  test('accepts a well formed surrogate pair and refuses an isolated surrogate', async () => {
    const key = 'printer-\u{1f600}'
    const canonical = canonicalSet([[first, key]])
    const result = await assignmentSetDigest(scope, [ref(first, key)])
    expect(result.count).toBe(1)
    expect(result.digest).toBe(sha256(canonical))
    await expect(
      assignmentSetDigest(scope, [ref(first, 'printer-\ud83d')]),
    ).rejects.toThrow()
  })

  test('exposes only the frozen count and the pin', async () => {
    const result = await assignmentSetDigest(scope, [ref(first, 'printer-a')])
    expect(Object.keys(result).sort()).toEqual(['count', 'digest'])
    expect(Object.isFrozen(result)).toBe(true)
    expect(result.count).toBe(1)
    expect(result.digest).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })
})
