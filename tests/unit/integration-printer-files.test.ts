import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MAX_PRINTER_FILE_BYTES,
  MachineQueueStore,
  validatePrinterFilePath,
  validatePrinterFileUpload,
} from '../../apps/farm/server/utils/integration-printer-files.ts'

const VALID_SHA256 =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'

describe('validatePrinterFilePath', () => {
  it('accepts valid relative printer file paths and allowed extensions', () => {
    const cases = [
      { path: 'benchy.gcode', extension: '.gcode' },
      { path: 'jobs/batch-1/part.gco', extension: '.gco' },
      { path: 'plates/plate_01.3mf', extension: '.3mf' },
      { path: 'prusa/bracket.bgcode', extension: '.bgcode' },
      { path: 'bambu/multi-color.gcode.3mf', extension: '.gcode.3mf' },
      { path: 'UPPER/CASE_PART.GCODE', extension: '.gcode' },
      { path: 'UPPER/PLATE.GCODE.3MF', extension: '.gcode.3mf' },
    ] as const

    for (const testCase of cases) {
      const result = validatePrinterFilePath(testCase.path)
      expect(result).toEqual({
        ok: true,
        path: testCase.path,
        extension: testCase.extension,
      })
    }
  })

  it('rejects empty, absolute, drive-prefixed, traversal, backslash, control-char, and bad-extension paths', () => {
    const invalidCases: Array<{ path: string; code: string }> = [
      { path: '', code: 'empty-path' },
      { path: '   ', code: 'empty-path' },
      { path: '/etc/passwd', code: 'absolute-path-not-allowed' },
      { path: '/jobs/benchy.gcode', code: 'absolute-path-not-allowed' },
      { path: 'C:benchy.gcode', code: 'windows-drive-not-allowed' },
      { path: 'c:/jobs/benchy.gcode', code: 'windows-drive-not-allowed' },
      { path: '../benchy.gcode', code: 'path-traversal-not-allowed' },
      { path: 'jobs/../benchy.gcode', code: 'path-traversal-not-allowed' },
      { path: './benchy.gcode', code: 'path-traversal-not-allowed' },
      { path: 'jobs/./benchy.gcode', code: 'path-traversal-not-allowed' },
      { path: 'jobs\\benchy.gcode', code: 'backslash-not-allowed' },
      { path: '..\\benchy.gcode', code: 'backslash-not-allowed' },
      { path: 'benchy\u0000.gcode', code: 'control-character' },
      { path: 'jobs/benchy\n.gcode', code: 'control-character' },
      { path: 'jobs/benchy\r.gcode', code: 'control-character' },
      { path: 'jobs/benchy\u007f.gcode', code: 'control-character' },
      { path: 'jobs//benchy.gcode', code: 'invalid-path-segment' },
      { path: 'jobs/benchy.gcode/', code: 'invalid-path-segment' },
      { path: ' benchy.gcode', code: 'invalid-path-segment' },
      { path: '.gcode', code: 'invalid-path-segment' },
      { path: 'jobs/.3mf', code: 'invalid-path-segment' },
      { path: 'benchy.stl', code: 'disallowed-extension' },
      { path: 'benchy.sh', code: 'disallowed-extension' },
      { path: 'benchy.gcode.zip', code: 'disallowed-extension' },
      { path: 'benchy', code: 'disallowed-extension' },
      { path: `${'a'.repeat(510)}.gcode`, code: 'path-too-long' },
    ]

    for (const testCase of invalidCases) {
      const result = validatePrinterFilePath(testCase.path)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.code).toBe(testCase.code)
      }
    }
  })
})

describe('validatePrinterFileUpload', () => {
  it('validates upload metadata and enforces storeOnly=true and autoStart=false', () => {
    const result = validatePrinterFileUpload({
      path: 'plates/plate-1.gcode.3mf',
      sizeBytes: 1024,
      sha256: VALID_SHA256.toUpperCase(),
    })

    expect(result).toEqual({
      ok: true,
      file: {
        path: 'plates/plate-1.gcode.3mf',
        extension: '.gcode.3mf',
        sizeBytes: 1024,
        sha256: VALID_SHA256,
        autoStart: false,
        storeOnly: true,
      },
    })
  })

  it('enforces default 256 MiB and custom maxBytes limits', () => {
    expect(DEFAULT_MAX_PRINTER_FILE_BYTES).toBe(256 * 1024 * 1024)

    const atDefaultLimit = validatePrinterFileUpload({
      path: 'large.bgcode',
      sizeBytes: DEFAULT_MAX_PRINTER_FILE_BYTES,
      sha256: VALID_SHA256,
    })
    expect(atDefaultLimit.ok).toBe(true)

    const overDefaultLimit = validatePrinterFileUpload({
      path: 'large.bgcode',
      sizeBytes: DEFAULT_MAX_PRINTER_FILE_BYTES + 1,
      sha256: VALID_SHA256,
    })
    expect(overDefaultLimit.ok).toBe(false)
    if (!overDefaultLimit.ok) {
      expect(overDefaultLimit.code).toBe('file-too-large')
    }

    const overCustomLimit = validatePrinterFileUpload({
      path: 'small.gcode',
      sizeBytes: 2049,
      sha256: VALID_SHA256,
      maxBytes: 2048,
    })
    expect(overCustomLimit.ok).toBe(false)
    if (!overCustomLimit.ok) {
      expect(overCustomLimit.code).toBe('file-too-large')
    }
  })

  it('rejects invalid sizeBytes, maxBytes, sha256, and autoStart attempts', () => {
    for (const badSize of [0, -1, 12.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const res = validatePrinterFileUpload({
        path: 'part.gcode',
        sizeBytes: badSize,
        sha256: VALID_SHA256,
      })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.code).toBe('invalid-size-bytes')
    }

    for (const badMax of [0, -100, 1.5]) {
      const res = validatePrinterFileUpload({
        path: 'part.gcode',
        sizeBytes: 100,
        sha256: VALID_SHA256,
        maxBytes: badMax,
      })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.code).toBe('invalid-max-bytes')
    }

    for (const badHash of [
      '',
      'abc',
      'g'.repeat(64),
      '0'.repeat(63),
      '0'.repeat(65),
    ]) {
      const res = validatePrinterFileUpload({
        path: 'part.gcode',
        sizeBytes: 100,
        sha256: badHash,
      })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.code).toBe('invalid-sha256')
    }

    const autoStartAttempt = validatePrinterFileUpload({
      path: 'part.gcode',
      sizeBytes: 100,
      sha256: VALID_SHA256,
      autoStart: true as unknown as false,
    })
    expect(autoStartAttempt.ok).toBe(false)
    if (!autoStartAttempt.ok) {
      expect(autoStartAttempt.code).toBe('auto-start-forbidden')
    }

    const nonStoreOnlyAttempt = validatePrinterFileUpload({
      path: 'part.gcode',
      sizeBytes: 100,
      sha256: VALID_SHA256,
      storeOnly: false as unknown as true,
    })
    expect(nonStoreOnlyAttempt.ok).toBe(false)
    if (!nonStoreOnlyAttempt.ok) {
      expect(nonStoreOnlyAttempt.code).toBe('auto-start-forbidden')
    }
  })
})

describe('MachineQueueStore', () => {
  function createStore() {
    let seq = 0
    return new MachineQueueStore({
      idGenerator: () => `q-${++seq}`,
      now: () => '2026-12-09T04:00:00.000Z',
    })
  }

  it('enqueues items in held state with storeOnly=true and never auto-starts', () => {
    const store = createStore()
    const scope = { farmId: 'farm-1', printerId: 'printer-a' }

    const first = store.enqueue(scope, {
      path: 'jobs/first.gcode',
      sizeBytes: 512,
      sha256: VALID_SHA256,
      requestedBy: 'erp-bot',
    })
    const second = store.enqueue(scope, {
      path: 'jobs/second.3mf',
      sizeBytes: 1024,
      sha256: VALID_SHA256,
    })

    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    if (!first.ok || !second.ok) return

    expect(first.item).toMatchObject({
      id: 'q-1',
      farmId: 'farm-1',
      printerId: 'printer-a',
      status: 'held',
      position: 0,
      autoStart: false,
      storeOnly: true,
      requestedBy: 'erp-bot',
      bedEmptyConfirmed: false,
      authorizedBy: null,
      dispatchedAt: null,
      cancelledAt: null,
    })
    expect(second.item.position).toBe(1)
    expect(second.item.status).toBe('held')

    const listed = store.list(scope)
    expect(listed.map((i) => i.id)).toEqual(['q-1', 'q-2'])

    // Defensive clone: mutating returned items cannot corrupt store state.
    listed[0]!.status = 'dispatched'
    expect(store.get(scope, 'q-1')?.status).toBe('held')
  })

  it('reorders held items only and compacts positions on cancel', () => {
    const store = createStore()
    const scope = { farmId: 'farm-1', printerId: 'printer-a' }

    store.enqueue(scope, {
      path: 'a.gcode',
      sizeBytes: 100,
      sha256: VALID_SHA256,
    })
    store.enqueue(scope, {
      path: 'b.gcode',
      sizeBytes: 100,
      sha256: VALID_SHA256,
    })
    store.enqueue(scope, {
      path: 'c.gcode',
      sizeBytes: 100,
      sha256: VALID_SHA256,
    })

    const reordered = store.reorder(scope, ['q-3', 'q-1', 'q-2'])
    expect(reordered.ok).toBe(true)
    expect(
      store.list(scope, { status: 'held' }).map((i) => [i.id, i.position]),
    ).toEqual([
      ['q-3', 0],
      ['q-1', 1],
      ['q-2', 2],
    ])

    // Rejects missing or duplicate IDs.
    expect(store.reorder(scope, ['q-3', 'q-1']).ok).toBe(false)
    expect(store.reorder(scope, ['q-3', 'q-3', 'q-1']).ok).toBe(false)

    // Cancel middle held item and verify remaining positions compact.
    const cancelled = store.cancel(scope, 'q-1')
    expect(cancelled.ok).toBe(true)
    if (cancelled.ok) {
      expect(cancelled.item.status).toBe('cancelled')
      expect(cancelled.item.position).toBeNull()
      expect(cancelled.item.cancelledAt).toBe('2026-12-09T04:00:00.000Z')
    }

    expect(
      store.list(scope, { status: 'held' }).map((i) => [i.id, i.position]),
    ).toEqual([
      ['q-3', 0],
      ['q-2', 1],
    ])

    // Cannot reorder cancelled item back into held list.
    const reorderWithCancelled = store.reorder(scope, ['q-3', 'q-2', 'q-1'])
    expect(reorderWithCancelled.ok).toBe(false)
    if (!reorderWithCancelled.ok) {
      expect(reorderWithCancelled.code).toBe('invalid-reorder')
    }

    // Cannot cancel an already cancelled item.
    const cancelAgain = store.cancel(scope, 'q-1')
    expect(cancelAgain.ok).toBe(false)
    if (!cancelAgain.ok) {
      expect(cancelAgain.code).toBe('invalid-state')
    }
  })

  it('refuses authorizeDispatch unless bedEmptyConfirmed is true and status is held', () => {
    const store = createStore()
    const scope = { farmId: 'farm-1', printerId: 'printer-a' }

    store.enqueue(scope, {
      path: 'part-1.gcode',
      sizeBytes: 256,
      sha256: VALID_SHA256,
    })
    store.enqueue(scope, {
      path: 'part-2.gcode',
      sizeBytes: 256,
      sha256: VALID_SHA256,
    })

    const unconfirmed = store.authorizeDispatch('q-1', {
      farmId: 'farm-1',
      printerId: 'printer-a',
      operatorUserId: 'op-42',
      bedEmptyConfirmed: false,
    })
    expect(unconfirmed.ok).toBe(false)
    if (!unconfirmed.ok) {
      expect(unconfirmed.code).toBe('bed-not-confirmed')
    }
    expect(store.get(scope, 'q-1')?.status).toBe('held')

    const missingOperator = store.authorizeDispatch('q-1', {
      farmId: 'farm-1',
      printerId: 'printer-a',
      operatorUserId: '   ',
      bedEmptyConfirmed: true,
    })
    expect(missingOperator.ok).toBe(false)
    if (!missingOperator.ok) {
      expect(missingOperator.code).toBe('invalid-operator')
    }

    const authorized = store.authorizeDispatch('q-1', {
      farmId: 'farm-1',
      printerId: 'printer-a',
      operatorUserId: 'op-42',
      bedEmptyConfirmed: true,
    })
    expect(authorized.ok).toBe(true)
    if (authorized.ok) {
      expect(authorized.item.status).toBe('dispatched')
      expect(authorized.item.bedEmptyConfirmed).toBe(true)
      expect(authorized.item.authorizedBy).toBe('op-42')
      expect(authorized.item.position).toBeNull()
      expect(authorized.item.dispatchedAt).toBe('2026-12-09T04:00:00.000Z')
    }

    // Remaining held item compacted to position 0.
    expect(
      store.list(scope, { status: 'held' }).map((i) => [i.id, i.position]),
    ).toEqual([['q-2', 0]])

    // Cannot dispatch twice or cancel after dispatch.
    const secondDispatch = store.authorizeDispatch('q-1', {
      farmId: 'farm-1',
      printerId: 'printer-a',
      operatorUserId: 'op-42',
      bedEmptyConfirmed: true,
    })
    expect(secondDispatch.ok).toBe(false)
    if (!secondDispatch.ok) {
      expect(secondDispatch.code).toBe('invalid-state')
    }

    const cancelDispatched = store.cancel(scope, 'q-1')
    expect(cancelDispatched.ok).toBe(false)
    if (!cancelDispatched.ok) {
      expect(cancelDispatched.code).toBe('invalid-state')
    }

    // Cannot dispatch a cancelled item.
    store.cancel(scope, 'q-2')
    const dispatchCancelled = store.authorizeDispatch('q-2', {
      farmId: 'farm-1',
      printerId: 'printer-a',
      operatorUserId: 'op-42',
      bedEmptyConfirmed: true,
    })
    expect(dispatchCancelled.ok).toBe(false)
    if (!dispatchCancelled.ok) {
      expect(dispatchCancelled.code).toBe('invalid-state')
    }
  })

  it('enforces strict farm and printer isolation across all operations', () => {
    const store = createStore()
    const farmAPrinter1 = { farmId: 'farm-a', printerId: 'printer-1' }
    const farmAPrinter2 = { farmId: 'farm-a', printerId: 'printer-2' }
    const farmBPrinter1 = { farmId: 'farm-b', printerId: 'printer-1' }

    const itemA1 = store.enqueue(farmAPrinter1, {
      path: 'a1.gcode',
      sizeBytes: 128,
      sha256: VALID_SHA256,
    })
    const itemA2 = store.enqueue(farmAPrinter2, {
      path: 'a2.gcode',
      sizeBytes: 128,
      sha256: VALID_SHA256,
    })
    const itemB1 = store.enqueue(farmBPrinter1, {
      path: 'b1.gcode',
      sizeBytes: 128,
      sha256: VALID_SHA256,
    })

    expect(itemA1.ok && itemA2.ok && itemB1.ok).toBe(true)

    expect(store.list(farmAPrinter1).map((i) => i.id)).toEqual(['q-1'])
    expect(store.list(farmAPrinter2).map((i) => i.id)).toEqual(['q-2'])
    expect(store.list(farmBPrinter1).map((i) => i.id)).toEqual(['q-3'])

    expect(store.get(farmAPrinter2, 'q-1')).toBeUndefined()
    expect(store.get(farmBPrinter1, 'q-1')).toBeUndefined()

    // Cross-printer and cross-farm reorder refused.
    expect(store.reorder(farmAPrinter1, ['q-2']).ok).toBe(false)
    expect(store.reorder(farmAPrinter1, ['q-3']).ok).toBe(false)

    // Cross-printer and cross-farm cancel refused.
    const crossPrinterCancel = store.cancel(farmAPrinter2, 'q-1')
    expect(crossPrinterCancel.ok).toBe(false)
    if (!crossPrinterCancel.ok)
      expect(crossPrinterCancel.code).toBe('not-found')

    const crossFarmCancel = store.cancel(farmBPrinter1, 'q-1')
    expect(crossFarmCancel.ok).toBe(false)
    if (!crossFarmCancel.ok) expect(crossFarmCancel.code).toBe('not-found')

    // Cross-printer and cross-farm dispatch refused even with bedEmptyConfirmed=true.
    const crossPrinterDispatch = store.authorizeDispatch('q-1', {
      farmId: 'farm-a',
      printerId: 'printer-2',
      operatorUserId: 'op-1',
      bedEmptyConfirmed: true,
    })
    expect(crossPrinterDispatch.ok).toBe(false)
    if (!crossPrinterDispatch.ok) {
      expect(crossPrinterDispatch.code).toBe('not-found')
    }

    const crossFarmDispatch = store.authorizeDispatch('q-1', {
      farmId: 'farm-b',
      printerId: 'printer-1',
      operatorUserId: 'op-1',
      bedEmptyConfirmed: true,
    })
    expect(crossFarmDispatch.ok).toBe(false)
    if (!crossFarmDispatch.ok) {
      expect(crossFarmDispatch.code).toBe('not-found')
    }

    // Original item remains untouched and held.
    expect(store.get(farmAPrinter1, 'q-1')?.status).toBe('held')
  })
})
