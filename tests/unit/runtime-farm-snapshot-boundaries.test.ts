// SPDX-License-Identifier: MIT
// Boundary regressions for the farm snapshot source (#576/#668): scope-bound
// snapshot selection and unknown observations. In-process fakes only; no
// server, browser, printer or external service is contacted.
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  createFarmSnapshotSource,
  type RawPrinterObservation,
} from '../../packages/connector/src/runtime/farm-snapshot-provider.ts'
import type {
  CompleteFarmSnapshot,
  FarmSnapshotProvider,
} from '../../packages/connector/src/webrtc/farm-status-sender.ts'
import type { AssignmentRef } from '../../packages/connector/src/webrtc/readonly-session.ts'
import type { ExtendedControlAction } from '../../packages/farm-protocol/src/control-actions.ts'
import type { PrinterState } from '../../packages/farm-protocol/src/state.ts'
import { SNAPSHOT_VALIDITY_MS } from '../../packages/connector/src/runtime/snapshot-window.ts'

type Binding = Parameters<FarmSnapshotProvider>[0]['binding']

type ReadOnlyFamily = 'qidi' | 'flashforge' | 'phrozen' | 'halot'

type QualificationReason = Extract<
  PrinterState['statusReason'],
  | 'qidi-simulated'
  | 'qidi-unqualified'
  | 'flashforge-simulated'
  | 'flashforge-unqualified'
  | 'phrozen-simulated'
  | 'phrozen-unqualified'
  | 'halot-simulated'
  | 'halot-unqualified'
>

/** The vendor each read-only family reports, as the farm publishes it. */
const readOnlyVendor: Readonly<Record<ReadOnlyFamily, string>> = {
  qidi: 'Qidi',
  flashforge: 'Flashforge',
  phrozen: 'Phrozen',
  halot: 'Creality',
}

/** The qualification reason each read-only family publishes. */
const readOnlyReason: Readonly<
  Record<
    ReadOnlyFamily,
    Readonly<{
      simulated: QualificationReason
      unqualified: QualificationReason
    }>
  >
> = {
  qidi: { simulated: 'qidi-simulated', unqualified: 'qidi-unqualified' },
  flashforge: {
    simulated: 'flashforge-simulated',
    unqualified: 'flashforge-unqualified',
  },
  phrozen: {
    simulated: 'phrozen-simulated',
    unqualified: 'phrozen-unqualified',
  },
  halot: { simulated: 'halot-simulated', unqualified: 'halot-unqualified' },
}

const readOnlyFamilies = Object.keys(readOnlyVendor) as ReadOnlyFamily[]

afterEach(() => {
  vi.useRealTimers()
})

function farm(
  printerKeys: readonly string[],
  options: {
    readOnlyControlsFor?: () => readonly ExtendedControlAction[]
  } = {},
) {
  const agentId = randomUUID()
  const refs: AssignmentRef[] = printerKeys.map((printerKey) => ({
    assignmentId: randomUUID(),
    agentId,
    printerKey,
  }))
  let now = 100
  const source = createFarmSnapshotSource({
    assignmentRefs: refs,
    nowMono: () => now,
    ...(options.readOnlyControlsFor
      ? { readOnlyControlsFor: options.readOnlyControlsFor }
      : {}),
  })
  const received: CompleteFarmSnapshot[] = []
  let unavailable = 0
  const controller = new AbortController()
  function open(
    overrides: {
      assignmentRefs?: readonly AssignmentRef[]
      binding?: Binding
    } = {},
  ) {
    return source.open({
      binding: (overrides.binding ?? { agent_id: agentId }) as Binding,
      deadlineMonoMs: 60_000,
      assignmentRefs: overrides.assignmentRefs ?? refs,
      signal: controller.signal,
      onComplete: (value) => void received.push(value),
      onUnavailable: () => void unavailable++,
    })
  }
  function observeMoonraker(printerKey: string, epoch = 1) {
    source.observe({
      printerKey,
      epoch,
      printer: {
        printerKey,
        state: 'printing',
        progress: 0.2,
        observedAt: 10,
      },
      status: {
        webhooks: { state: 'ready' },
        print_stats: { state: 'printing' },
        virtual_sdcard: { progress: 0.2 },
      },
      fieldObservedAtMonoMs: { webhooks: now, printState: now, progress: now },
      receivedAtMonoMs: now,
    })
  }
  function observeReadOnly(
    printerKey: string,
    family: ReadOnlyFamily,
    options: { epoch?: number; simulated?: boolean; reason?: boolean } = {},
  ) {
    const { epoch = 1, simulated = true, reason = true } = options
    const statusReason = simulated
      ? readOnlyReason[family].simulated
      : readOnlyReason[family].unqualified
    const printer: RawPrinterObservation['printer'] = {
      printerKey,
      state: 'printing',
      progress: 0.5,
      identity: { vendor: readOnlyVendor[family] },
      ...(reason ? { statusReason } : {}),
      observedAt: 20,
    }
    const timing: Record<string, number> = {
      state: now,
      progress: now,
      identity: now,
      ...(reason ? { statusReason: now } : {}),
    }
    source.observe({
      printerKey,
      epoch,
      printer,
      receivedAtMonoMs: now,
      fieldObservedAtMonoMs: { [family]: timing },
    } as RawPrinterObservation)
  }
  return {
    source,
    agentId,
    refs,
    received,
    open,
    observeMoonraker,
    observeReadOnly,
    unavailable: () => unavailable,
    setNow: (value: number) => {
      now = value
    },
    close: () => {
      controller.abort()
      source.close()
    },
  }
}

describe('scope-bound snapshot selection', () => {
  test('a session scope that differs from the configured scope never opens', () => {
    const f = farm(['a', 'b'])
    try {
      f.observeMoonraker('a')
      f.observeMoonraker('b')
      // A different printer set of the same size.
      expect(() =>
        f.open({
          assignmentRefs: [
            { ...f.refs[0]!, printerKey: 'a' },
            { ...f.refs[1]!, printerKey: 'foreign' },
          ],
        }),
      ).toThrow(/Exact configured scope required/)
      // A narrower scope.
      expect(() => f.open({ assignmentRefs: [f.refs[0]!] })).toThrow(
        /Exact configured scope required/,
      )
      // A wider scope.
      expect(() =>
        f.open({
          assignmentRefs: [
            ...f.refs,
            {
              assignmentId: randomUUID(),
              agentId: f.agentId,
              printerKey: 'extra',
            },
          ],
        }),
      ).toThrow(/Exact configured scope required/)
      // The same printers under a different assignment.
      expect(() =>
        f.open({
          assignmentRefs: [
            { ...f.refs[0]!, assignmentId: randomUUID() },
            f.refs[1]!,
          ],
        }),
      ).toThrow(/Exact configured scope required/)
      expect(f.received).toHaveLength(0)
      expect(f.unavailable()).toBe(0)
    } finally {
      f.close()
    }
  })

  test('a session scope admitted for another agent never opens', () => {
    const f = farm(['a'])
    try {
      f.observeMoonraker('a')
      expect(() =>
        f.open({
          assignmentRefs: [{ ...f.refs[0]!, agentId: randomUUID() }],
        }),
      ).toThrow(/Assignment scope/)
      expect(f.received).toHaveLength(0)
    } finally {
      f.close()
    }
  })

  test('a session admitted for another agent never opens', () => {
    const f = farm(['a'])
    try {
      f.observeMoonraker('a')
      expect(() =>
        f.open({ binding: { agent_id: randomUUID() } as Binding }),
      ).toThrow(/Admission agent mismatch/)
      expect(f.received).toHaveLength(0)
    } finally {
      f.close()
    }
  })

  test('a rejected scope does not consume the single session slot', () => {
    const f = farm(['a'])
    try {
      f.observeMoonraker('a')
      expect(() =>
        f.open({
          assignmentRefs: [{ ...f.refs[0]!, printerKey: 'foreign' }],
        }),
      ).toThrow(/Exact configured scope required/)
      const session = f.open()
      expect(f.received).toHaveLength(1)
      session.close()
    } finally {
      f.close()
    }
  })

  test('only one session may read the source at a time', () => {
    const f = farm(['a'])
    try {
      f.observeMoonraker('a')
      const first = f.open()
      expect(() => f.open()).toThrow(/One provider per source/)
      expect(f.received).toHaveLength(1)
      first.close()
      const second = f.open()
      expect(f.received).toHaveLength(2)
      second.close()
    } finally {
      f.close()
    }
  })

  test('the configured assignment scope is bounded', () => {
    expect(() =>
      createFarmSnapshotSource({
        assignmentRefs: [],
        nowMono: () => 0,
      }),
    ).toThrow(/Configured assignment bound/)
    const agentId = randomUUID()
    expect(() =>
      createFarmSnapshotSource({
        assignmentRefs: Array.from({ length: 17 }, (_, index) => ({
          assignmentId: randomUUID(),
          agentId,
          printerKey: `p${index}`,
        })),
        nowMono: () => 0,
      }),
    ).toThrow(/Configured assignment bound/)
  })

  test('an observation outside the configured scope closes the source', () => {
    const f = farm(['a'])
    try {
      f.observeMoonraker('a')
      f.open()
      expect(() => f.observeMoonraker('outside')).toThrow(
        /Unconfigured printer/,
      )
      expect(f.received).toHaveLength(1)
      // The source is terminal: no later observation publishes again.
      expect(f.unavailable()).toBe(1)
      f.observeMoonraker('a')
      expect(f.received).toHaveLength(1)
    } finally {
      f.close()
    }
  })

  test('the published snapshot carries exactly the configured scope', () => {
    const f = farm(['a', 'b'])
    try {
      f.observeMoonraker('a')
      f.observeMoonraker('b')
      f.open()
      const published = f.received.at(-1)!
      expect(published.assignmentRefs).toEqual(f.refs)
      expect(published.printers.map((printer) => printer.printerKey)).toEqual([
        'a',
        'b',
      ])
    } finally {
      f.close()
    }
  })
})

describe('unknown observations', () => {
  test('a read-only vendor withdrawal publishes an unknown printer', () => {
    const f = farm(['healthy', 'quiet'])
    try {
      f.observeMoonraker('healthy')
      f.observeReadOnly('quiet', 'qidi')
      f.open()
      expect(f.received.at(-1)!.printers[1]!.state).toBe('printing')
      f.source.invalidate({
        printerKey: 'quiet',
        epoch: 1,
        readOnly: { family: 'qidi', simulated: true },
      })
      const unknown = f.received.at(-1)!.printers[1]!
      expect(unknown.state).toBe('unknown')
      expect(unknown.identity).toEqual({ vendor: 'Qidi' })
      expect(unknown.statusReason).toBe('qidi-simulated')
      expect(unknown.controls).toEqual([])
      expect(unknown.progress).toBeUndefined()
      expect(f.unavailable()).toBe(0)
    } finally {
      f.close()
    }
  })

  test.each(readOnlyFamilies)(
    'every read-only family publishes a valid unknown state when it expires (%s)',
    (family) => {
      const f = farm(['healthy', 'slow'])
      try {
        f.observeMoonraker('healthy')
        f.observeReadOnly('slow', family)
        f.open()
        f.setNow(100 + SNAPSHOT_VALIDITY_MS)
        f.observeMoonraker('healthy')
        const published = f.received.at(-1)!
        expect(f.unavailable()).toBe(0)
        expect(published.printers[1]!.state).toBe('unknown')
        expect(published.printers[1]!.identity).toEqual({
          vendor: readOnlyVendor[family],
        })
        expect(published.printers[1]!.statusReason).toBe(`${family}-simulated`)
        expect(published.printers[1]!.controls).toEqual([])
        expect(published.printers[1]!.progress).toBeUndefined()
      } finally {
        f.close()
      }
    },
  )

  test('an expired read-only observation publishes unknown while a healthy peer keeps the farm alive', () => {
    const f = farm(['healthy', 'slow'])
    try {
      f.observeMoonraker('healthy')
      f.observeReadOnly('slow', 'qidi')
      f.open()
      f.setNow(100 + SNAPSHOT_VALIDITY_MS)
      f.observeMoonraker('healthy')
      const published = f.received.at(-1)!
      expect(published.printers[1]!.state).toBe('unknown')
      expect(published.printers[1]!.statusReason).toBe('qidi-simulated')
      expect(f.unavailable()).toBe(0)
    } finally {
      f.close()
    }
  })

  test('an expired read-only observation without a qualification reason keeps the farm alive', () => {
    const f = farm(['healthy', 'slow'])
    try {
      f.observeMoonraker('healthy')
      f.observeReadOnly('slow', 'qidi', { reason: false })
      f.open()
      expect(f.unavailable()).toBe(0)
      f.setNow(100 + SNAPSHOT_VALIDITY_MS)
      f.observeMoonraker('healthy')
      expect(f.unavailable()).toBe(0)
      expect(f.received.at(-1)!.printers[1]!.state).toBe('unknown')
    } finally {
      f.close()
    }
  })

  test('an unknown printer advertises no controls even when the collector offers them', () => {
    const f = farm(['healthy', 'slow'], {
      readOnlyControlsFor: () => ['pause'],
    })
    try {
      f.observeMoonraker('healthy')
      f.observeReadOnly('slow', 'qidi')
      f.open()
      // The live read-only printer may carry the collector's control.
      expect(f.received.at(-1)!.printers[1]!.controls).toEqual(['pause'])
      f.setNow(100 + SNAPSHOT_VALIDITY_MS)
      f.observeMoonraker('healthy')
      const unknown = f.received.at(-1)!.printers[1]!
      expect(unknown.state).toBe('unknown')
      expect(unknown.controls).toEqual([])
      expect(f.unavailable()).toBe(0)
    } finally {
      f.close()
    }
  })

  test('a silent read-only printer alone never publishes a snapshot', () => {
    const f = farm(['quiet'])
    try {
      f.source.invalidate({
        printerKey: 'quiet',
        epoch: 1,
        readOnly: { family: 'qidi', simulated: true },
      })
      f.open()
      expect(f.received).toHaveLength(0)
      expect(f.unavailable()).toBe(1)
    } finally {
      f.close()
    }
  })
})
