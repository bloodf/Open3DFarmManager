// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import type { SpoolSummary } from '../../packages/farm-protocol/src/inventory.ts'
import type {
  FarmObservation,
  FarmRow,
  FarmSpoolObservation,
} from '../../apps/farm/app/utils/farm-view.ts'
import {
  checkSpoolConfirmation,
  confirmSpoolDraft,
  createSpoolDraft,
  draftMatchesContext,
  loadActiveSpoolSelection,
  removeSpoolSelection,
  repairSpoolDraft,
  unavailableSpoolSlots,
  selectionDisplayAssignments,
  spoolConfirmationContext,
  type ActiveSpoolSelection,
  type SpoolConfirmationContext,
} from '../../apps/farm/app/utils/active-spool-confirmation.ts'
import { activeSlotSpools } from '../../apps/farm/app/utils/slot-spools.ts'
import type { SpoolStorage } from '../../apps/farm/app/utils/confirmed-spool-storage.ts'

const farmA = '00000000-0000-4000-8000-000000000001'
const farmB = '00000000-0000-4000-8000-000000000002'
const assignmentId = '00000000-0000-4000-8000-000000000003'
const agentId = '00000000-0000-4000-8000-000000000004'
const reincarnated = '00000000-0000-4000-8000-000000000005'
const s1 = '00000000-0000-4000-8000-000000000011'
const s2 = '00000000-0000-4000-8000-000000000022'
const slot = 'ams:0:0'
const now = { wall: 1_000_000, mono: 500_000 }

class Memory implements SpoolStorage {
  data = new Map<string, string>()
  failWrites = false
  getItem(key: string) {
    return this.data.get(key) ?? null
  }
  setItem(key: string, value: string) {
    if (this.failWrites) throw new Error('quota')
    this.data.set(key, value)
  }
}
const v2Key = (farmId: string) => `openfarm.active-spool.v2.${farmId}.P`
const legacyKey = (farmId: string) => `openfarm.active-spool.${farmId}.P`

function spool(spoolId: number, extra: Partial<SpoolSummary> = {}) {
  return {
    spoolId,
    name: 'PLA',
    material: 'PLA',
    colorHex: 'ff4400',
    remainingGrams: 250,
    location: null,
    archived: false,
    ...extra,
  } satisfies SpoolSummary
}

function row(
  options: {
    assignmentId?: string
    connection?: FarmRow['connection']
    historical?: boolean
    externalActive?: boolean
    status?: 'active' | 'revoked'
  } = {},
): FarmRow {
  const materials = [
    { slot, materialType: 'PLA' },
    ...(options.externalActive ? [{ slot: 'external', active: true }] : []),
  ]
  return {
    assignment: {
      assignmentId: options.assignmentId ?? assignmentId,
      agentId,
      printerKey: 'P',
      status: options.status ?? 'active',
      connectorStatus: 'approved',
    },
    connection: options.connection ?? 'authenticated',
    observation: {
      state: {
        materials,
        observedAt: now.wall,
      } as unknown as FarmObservation['state'],
      received: { ...now },
      sourceClockComparable: false,
      historical: options.historical ?? false,
    },
    localOrigin: null,
  }
}

function inventory(
  serviceId: string | undefined,
  spools: SpoolSummary[],
  extra: Partial<FarmSpoolObservation> = {},
): FarmSpoolObservation {
  return {
    agentId,
    inventory: {
      observedAt: now.wall,
      stale: false,
      total: spools.length,
      ...(serviceId ? { serviceId } : {}),
      spools,
    },
    received: { ...now },
    historical: false,
    ...extra,
  }
}

function context(
  options: {
    farmId?: string
    viewGeneration?: number
    row?: FarmRow
    inventory?: FarmSpoolObservation[]
    now?: { wall: number; mono: number }
  } = {},
): SpoolConfirmationContext {
  return spoolConfirmationContext({
    farmId: options.farmId ?? farmA,
    viewGeneration: options.viewGeneration ?? 1,
    row: options.row ?? row(),
    inventory: options.inventory ?? [inventory(s1, [spool(11)])],
    now: options.now ?? now,
  })
}

function loaded(storage: Memory, current: SpoolConfirmationContext) {
  const load = loadActiveSpoolSelection(storage, current.scope)
  if (load.kind !== 'ready') throw new Error(`load ${load.reason}`)
  return load.selection
}

function confirm(
  storage: Memory,
  draftContext: SpoolConfirmationContext,
  finalContext: SpoolConfirmationContext | null = draftContext,
  selection: ActiveSpoolSelection | null = loaded(storage, draftContext),
  spoolId = 11,
) {
  return confirmSpoolDraft({
    storage,
    draft: createSpoolDraft(draftContext, slot, spoolId),
    context: finalContext,
    selection,
  })
}

describe('active spool confirmation context', () => {
  it('carries farm, assignment, agent, printer, live slots and the current service together', () => {
    expect(context()).toEqual({
      scope: { farmId: farmA, printerKey: 'P', assignmentId, agentId },
      viewGeneration: 1,
      live: true,
      moonrakerManaged: false,
      slots: [slot],
      service: { kind: 'current', serviceId: s1, spools: [spool(11)] },
    })
  })

  it('refuses a service it cannot attribute to exactly one fresh mirror', () => {
    expect(context({ inventory: [] }).service).toEqual({
      kind: 'unavailable',
      reason: 'absent',
    })
    expect(
      context({ inventory: [inventory(s1, []), inventory(s2, [])] }).service,
    ).toEqual({ kind: 'unavailable', reason: 'ambiguous' })
    expect(
      context({ inventory: [inventory(undefined, [spool(11)])] }).service,
    ).toEqual({ kind: 'unavailable', reason: 'no-service' })
    expect(
      context({ inventory: [inventory(s1, [], { historical: true })] }).service,
    ).toEqual({ kind: 'unavailable', reason: 'stale' })
    // Exactly 30 seconds old is already stale.
    expect(
      context({
        inventory: [
          inventory(s1, [], { received: { wall: now.wall, mono: 470_000 } }),
        ],
      }).service,
    ).toEqual({ kind: 'unavailable', reason: 'stale' })
  })

  it('is not live for historical, disconnected or revoked observations', () => {
    for (const current of [
      row({ historical: true }),
      row({ connection: 'closed' }),
      row({ status: 'revoked' }),
    ]) {
      const result = context({ row: current })
      expect(result.live).toBe(false)
      expect(result.slots).toEqual([])
    }
  })
})

describe('active spool drafts', () => {
  it('a scope, generation or service change invalidates the draft', () => {
    const draft = createSpoolDraft(context(), slot, 11)
    expect(draftMatchesContext(draft, context())).toBe(true)
    expect(draftMatchesContext(draft, context({ farmId: farmB }))).toBe(false)
    expect(draftMatchesContext(draft, context({ viewGeneration: 2 }))).toBe(
      false,
    )
    expect(
      draftMatchesContext(
        draft,
        context({ row: row({ assignmentId: reincarnated }) }),
      ),
    ).toBe(false)
    expect(
      draftMatchesContext(
        draft,
        context({ inventory: [inventory(s2, [spool(11)])] }),
      ),
    ).toBe(false)
    expect(draftMatchesContext(draft, null)).toBe(false)
  })

  it('never writes storage while only a draft exists', () => {
    const storage = new Memory()
    createSpoolDraft(context(), slot, 11)
    expect(storage.data.size).toBe(0)
  })
})

describe('active spool confirmation guard', () => {
  it('confirms the exact slot under the current service and returns the stored identity', () => {
    const storage = new Memory()
    const result = confirm(storage, context())
    expect(result).toEqual({
      kind: 'confirmed',
      selection: {
        scope: { farmId: farmA, printerKey: 'P', assignmentId, agentId },
        confirmed: { [slot]: { spoolId: 11, serviceId: s1 } },
        unconfirmed: {},
      },
    })
    expect(JSON.parse(storage.getItem(v2Key(farmA)) ?? 'null')).toEqual({
      version: 2,
      farmId: farmA,
      printerKey: 'P',
      assignmentId,
      agentId,
      slots: { [slot]: { spoolId: 11, serviceId: s1 } },
      unconfirmed: {},
    })
  })

  it('the same id under another service is a new explicit confirmation, never a rebind', () => {
    const storage = new Memory()
    expect(confirm(storage, context()).kind).toBe('confirmed')
    const onS2 = context({ inventory: [inventory(s2, [spool(11)])] })
    // An S1 draft that is still open when the service changes cannot save.
    expect(confirm(storage, context(), onS2)).toEqual({
      kind: 'blocked',
      reason: 'service',
    })
    expect(loaded(storage, onS2).confirmed).toEqual({
      [slot]: { spoolId: 11, serviceId: s1 },
    })
    const result = confirm(storage, onS2)
    expect(result.kind === 'confirmed' && result.selection.confirmed).toEqual({
      [slot]: { spoolId: 11, serviceId: s2 },
    })
  })

  it('keeps farms apart: a farm A draft cannot save into farm B', () => {
    const storage = new Memory()
    expect(confirm(storage, context(), context({ farmId: farmB }))).toEqual({
      kind: 'blocked',
      reason: 'context',
    })
    expect(confirm(storage, context()).kind).toBe('confirmed')
    const inB = context({ farmId: farmB })
    expect(loaded(storage, inB)).toEqual({
      scope: inB.scope,
      confirmed: {},
      unconfirmed: {},
    })
    expect(storage.getItem(v2Key(farmB))).toBeNull()
  })

  it('a reincarnated assignment neither inherits nor accepts an old confirmation', () => {
    const storage = new Memory()
    expect(confirm(storage, context()).kind).toBe('confirmed')
    const again = context({ row: row({ assignmentId: reincarnated }) })
    expect(loadActiveSpoolSelection(storage, again.scope)).toEqual({
      kind: 'invalid',
      reason: 'scope',
    })
    expect(confirm(storage, context(), again, null)).toEqual({
      kind: 'blocked',
      reason: 'context',
    })
  })

  it('rechecks the final context at save time', () => {
    const storage = new Memory()
    const draftContext = context()
    const cases: [SpoolConfirmationContext | null, string][] = [
      [null, 'context'],
      [context({ viewGeneration: 2 }), 'context'],
      [context({ row: row({ historical: true }) }), 'observation'],
      [context({ row: row({ connection: 'closed' }) }), 'observation'],
      [context({ row: row({ externalActive: true }) }), 'moonraker'],
      [
        context({ inventory: [inventory(s1, [], { historical: true })] }),
        'service',
      ],
      [
        context({
          now: { wall: now.wall + 30_000, mono: now.mono + 30_000 },
        }),
        'observation',
      ],
    ]
    for (const [finalContext, reason] of cases)
      expect(
        confirm(
          storage,
          draftContext,
          finalContext,
          loaded(storage, draftContext),
        ),
      ).toEqual({ kind: 'blocked', reason })
    expect(storage.data.size).toBe(0)
  })

  it('refuses absent, duplicate, archived and already used spools', () => {
    const storage = new Memory()
    const withRows = (spools: SpoolSummary[]) =>
      context({ inventory: [inventory(s1, spools)] })
    expect(confirm(storage, withRows([spool(12)]))).toEqual({
      kind: 'blocked',
      reason: 'absent',
    })
    expect(confirm(storage, withRows([spool(11), spool(11)]))).toEqual({
      kind: 'blocked',
      reason: 'duplicate',
    })
    expect(confirm(storage, withRows([spool(11, { archived: true })]))).toEqual(
      { kind: 'blocked', reason: 'archived' },
    )
    // A typed id outside the bounded mirror cannot be confirmed.
    expect(confirm(storage, context(), context(), undefined, 99)).toEqual({
      kind: 'blocked',
      reason: 'absent',
    })
    expect(storage.data.size).toBe(0)
    const draft = createSpoolDraft(context(), 'ams:0:1', 11)
    const selection: ActiveSpoolSelection = {
      scope: context().scope,
      confirmed: { [slot]: { spoolId: 11, serviceId: s1 } },
      unconfirmed: {},
    }
    const twoSlots = {
      ...context(),
      slots: [slot, 'ams:0:1'],
    }
    expect(checkSpoolConfirmation(draft, twoSlots, selection)).toEqual({
      kind: 'blocked',
      reason: 'assigned',
    })
    expect(checkSpoolConfirmation(draft, context(), selection)).toEqual({
      kind: 'blocked',
      reason: 'slot',
    })
  })

  it('a failed storage write leaves the slot unconfirmed and emits nothing to unlock', () => {
    const storage = new Memory()
    storage.failWrites = true
    expect(confirm(storage, context())).toEqual({
      kind: 'failed',
      reason: 'write',
    })
    expect(storage.data.size).toBe(0)
    expect(
      confirmSpoolDraft({
        storage: null,
        draft: createSpoolDraft(context(), slot, 11),
        context: context(),
        selection: loaded(new Memory(), context()),
      }),
    ).toEqual({ kind: 'failed', reason: 'read' })
    storage.failWrites = false
    storage.setItem(v2Key(farmA), '{not json')
    expect(loadActiveSpoolSelection(storage, context().scope)).toEqual({
      kind: 'invalid',
      reason: 'data',
    })
    expect(
      confirm(storage, context(), context(), {
        scope: context().scope,
        confirmed: {},
        unconfirmed: {},
      }),
    ).toEqual({ kind: 'failed', reason: 'data' })
    expect(storage.getItem(v2Key(farmA))).toBe('{not json')
  })
})

describe('legacy selections and local removal', () => {
  it('shows legacy ids as unconfirmed and never upgrades them on load', () => {
    const storage = new Memory()
    storage.setItem(legacyKey(farmA), JSON.stringify({ [slot]: 11, other: 12 }))
    const selection = loaded(storage, context())
    expect(selection.confirmed).toEqual({})
    expect(selection.unconfirmed).toEqual({ [slot]: 11, other: 12 })
    expect(storage.getItem(v2Key(farmA))).toBeNull()
    const result = confirm(storage, context(), context(), selection)
    expect(result.kind === 'confirmed' && result.selection).toEqual({
      scope: context().scope,
      confirmed: { [slot]: { spoolId: 11, serviceId: s1 } },
      unconfirmed: { other: 12 },
    })
    expect(storage.getItem(legacyKey(farmA))).toBe(
      JSON.stringify({ [slot]: 11, other: 12 }),
    )
    expect(loaded(storage, context())).toEqual({
      scope: context().scope,
      confirmed: { [slot]: { spoolId: 11, serviceId: s1 } },
      unconfirmed: { other: 12 },
    })
    expect(
      selectionDisplayAssignments(loaded(storage, context()), {
        ...context(),
        slots: [slot, 'other'],
      }),
    ).toEqual({
      [slot]: 11,
      other: 12,
    })
    expect(unavailableSpoolSlots(loaded(storage, context()), [slot])).toEqual([
      'other',
    ])
    const removed = removeSpoolSelection({
      storage,
      selection: loaded(storage, context()),
      scope: context().scope,
      slot: 'other',
    })
    expect(removed.kind).toBe('removed')
    expect(loaded(storage, context()).unconfirmed).toEqual({})
    expect(loaded(storage, context()).confirmed).toEqual({
      [slot]: { spoolId: 11, serviceId: s1 },
    })
  })

  it('the last removal is an authoritative empty record, so legacy does not come back', () => {
    const storage = new Memory()
    storage.setItem(legacyKey(farmA), JSON.stringify({ [slot]: 11 }))
    const current = context()
    const result = removeSpoolSelection({
      storage,
      selection: loaded(storage, current),
      scope: current.scope,
      slot,
    })
    expect(result).toEqual({
      kind: 'removed',
      selection: { scope: current.scope, confirmed: {}, unconfirmed: {} },
    })
    expect(loaded(storage, current)).toEqual({
      scope: current.scope,
      confirmed: {},
      unconfirmed: {},
    })
    storage.failWrites = true
    expect(
      removeSpoolSelection({
        storage,
        selection: loaded(storage, current),
        scope: current.scope,
        slot,
      }),
    ).toEqual({ kind: 'failed', reason: 'write' })
    expect(
      removeSpoolSelection({
        storage,
        selection: loaded(storage, current),
        scope: context({ farmId: farmB }).scope,
        slot,
      }),
    ).toEqual({ kind: 'failed', reason: 'scope' })
  })

  it('draws only legacy ids and confirmations of the current service for the current scope', () => {
    const selection: ActiveSpoolSelection = {
      scope: context().scope,
      confirmed: { [slot]: { spoolId: 11, serviceId: s1 } },
      unconfirmed: { other: 12 },
    }
    expect(
      selectionDisplayAssignments(selection, {
        ...context(),
        slots: [slot, 'other'],
      }),
    ).toEqual({
      [slot]: 11,
      other: 12,
    })
    expect(
      selectionDisplayAssignments(selection, {
        ...context({ inventory: [inventory(s2, [spool(11)])] }),
        slots: [slot, 'other'],
      }),
    ).toEqual({ other: 12 })
    expect(
      selectionDisplayAssignments(selection, context({ farmId: farmB })),
    ).toBeUndefined()
    expect(selectionDisplayAssignments(undefined, context())).toBeUndefined()
    // Saved unavailable slots stay in selection state, outside live slot membership.
    expect(selectionDisplayAssignments(selection, context())).toEqual({
      [slot]: 11,
    })
    expect(selection.unconfirmed).toEqual({ other: 12 })
    expect(unavailableSpoolSlots(selection, context().slots)).toEqual(['other'])
  })
})

describe('deliberate confirmation repair', () => {
  function repair(
    storage: Memory,
    chosen = context(),
    current: SpoolConfirmationContext | null = chosen,
  ) {
    return repairSpoolDraft({
      storage,
      draft: createSpoolDraft(chosen, slot, 11),
      context: current,
    })
  }

  it('requires deliberate repair after legitimate reassignment and carries no old bindings', () => {
    const storage = new Memory()
    storage.setItem(legacyKey(farmA), JSON.stringify({ [slot]: 11, other: 12 }))
    expect(confirm(storage, context()).kind).toBe('confirmed')
    const reassigned = context({ row: row({ assignmentId: reincarnated }) })
    const before = storage.getItem(v2Key(farmA))
    expect(loadActiveSpoolSelection(storage, reassigned.scope)).toEqual({
      kind: 'invalid',
      reason: 'scope',
    })
    expect(storage.getItem(v2Key(farmA))).toBe(before)
    expect(repair(storage, reassigned)).toEqual({
      kind: 'confirmed',
      selection: {
        scope: reassigned.scope,
        confirmed: { [slot]: { spoolId: 11, serviceId: s1 } },
        unconfirmed: {},
      },
    })
    expect(loaded(storage, reassigned)).toEqual({
      scope: reassigned.scope,
      confirmed: { [slot]: { spoolId: 11, serviceId: s1 } },
      unconfirmed: {},
    })
    // The old tab still cannot replace the current assignment with its old draft.
    expect(repair(storage, context(), reassigned)).toEqual({
      kind: 'blocked',
      reason: 'context',
    })
  })

  it('repairs invalid storage only with a new choice and fresh exact evidence', () => {
    const storage = new Memory()
    storage.setItem(v2Key(farmA), '{invalid')
    const before = storage.getItem(v2Key(farmA))
    const cases: [SpoolConfirmationContext | null, string][] = [
      [null, 'context'],
      [context({ farmId: farmB }), 'context'],
      [context({ viewGeneration: 2 }), 'context'],
      [
        { ...context(), scope: { ...context().scope, agentId: reincarnated } },
        'context',
      ],
      [context({ row: row({ connection: 'closed' }) }), 'observation'],
      [context({ row: row({ historical: true }) }), 'observation'],
      [context({ row: row({ status: 'revoked' }) }), 'observation'],
      [context({ row: row({ externalActive: true }) }), 'moonraker'],
      [
        context({ inventory: [inventory(s1, [], { historical: true })] }),
        'service',
      ],
      [context({ inventory: [inventory(s2, [spool(11)])] }), 'service'],
      [{ ...context(), slots: [] }, 'slot'],
      [context({ inventory: [inventory(s1, [])] }), 'absent'],
      [
        context({ inventory: [inventory(s1, [spool(11), spool(11)])] }),
        'duplicate',
      ],
      [
        context({
          inventory: [inventory(s1, [spool(11, { archived: true })])],
        }),
        'archived',
      ],
    ]
    for (const [current, reason] of cases) {
      expect(repair(storage, context(), current)).toEqual({
        kind: 'blocked',
        reason,
      })
      expect(storage.getItem(v2Key(farmA))).toBe(before)
    }
    expect(repair(storage)).toEqual({
      kind: 'confirmed',
      selection: {
        scope: context().scope,
        confirmed: { [slot]: { spoolId: 11, serviceId: s1 } },
        unconfirmed: {},
      },
    })
    // A valid record repaired by another tab must survive a stale repair click.
    expect(repair(storage)).toEqual({ kind: 'blocked', reason: 'context' })
  })

  it('a failed repair never confirms or grants remaining grams', () => {
    const storage = new Memory()
    storage.setItem(v2Key(farmA), '{invalid')
    storage.failWrites = true
    expect(repair(storage)).toEqual({ kind: 'failed', reason: 'write' })
    expect(storage.getItem(v2Key(farmA))).toBe('{invalid')
    expect(loadActiveSpoolSelection(storage, context().scope)).toEqual({
      kind: 'invalid',
      reason: 'data',
    })
    expect(
      activeSlotSpools({
        farmId: farmA,
        row: row(),
        inventory: [inventory(s1, [spool(11)])],
        now,
        assignments: {},
      }),
    ).toEqual([])
    expect(
      repairSpoolDraft({
        storage: null,
        draft: createSpoolDraft(context(), slot, 11),
        context: context(),
      }),
    ).toEqual({ kind: 'failed', reason: 'read' })
    const unreadable: SpoolStorage = {
      getItem() {
        throw new Error('denied')
      },
      setItem() {
        throw new Error('must not write')
      },
    }
    expect(
      repairSpoolDraft({
        storage: unreadable,
        draft: createSpoolDraft(context(), slot, 11),
        context: context(),
      }),
    ).toEqual({ kind: 'failed', reason: 'read' })
  })

  it('retains unconfirmed selections without granting grams or live slot membership', () => {
    const storage = new Memory()
    storage.setItem(legacyKey(farmA), JSON.stringify({ [slot]: 11, other: 12 }))
    expect(confirm(storage, context()).kind).toBe('confirmed')
    const selection = loaded(storage, context())
    expect(selection.unconfirmed).toEqual({ other: 12 })
    expect(unavailableSpoolSlots(selection, [slot])).toEqual(['other'])
    expect(selectionDisplayAssignments(selection, context())).toEqual({
      [slot]: 11,
    })
    const display = selectionDisplayAssignments(selection, {
      ...context(),
      slots: [slot, 'other'],
    })
    expect(display).toEqual({ [slot]: 11, other: 12 })
    if (display === undefined)
      throw new Error('Missing current-scope display assignments')
    const active = activeSlotSpools({
      farmId: farmA,
      row: row(),
      inventory: [inventory(s1, [spool(11), spool(12)])],
      now,
      assignments: display,
    })
    expect(
      active.map((item) => ({
        slot: item.slot,
        remainingGrams: item.remainingGrams,
      })),
    ).toEqual([
      { slot: 'other', remainingGrams: undefined },
      { slot, remainingGrams: undefined },
    ])
    expect(
      checkSpoolConfirmation(
        createSpoolDraft(context(), 'other', 12),
        context(),
        selection,
      ),
    ).toEqual({ kind: 'blocked', reason: 'slot' })
    const supported = {
      ...context({ inventory: [inventory(s1, [spool(11), spool(12)])] }),
      slots: [slot, 'other'],
    }
    const result = confirmSpoolDraft({
      storage,
      draft: createSpoolDraft(supported, 'other', 12),
      context: supported,
      selection,
    })
    expect(result.kind).toBe('confirmed')
    expect(loaded(storage, supported)).toEqual({
      scope: supported.scope,
      confirmed: {
        [slot]: { spoolId: 11, serviceId: s1 },
        other: { spoolId: 12, serviceId: s1 },
      },
      unconfirmed: {},
    })
  })
})
