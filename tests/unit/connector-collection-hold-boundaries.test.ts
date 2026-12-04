// Fake driver and a private temporary journal only: no printer, simulator or
// network is contacted.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ExtendedControlAction } from '../../packages/farm-protocol/src/control-actions.ts'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'
import type { PauseDriver } from '../../packages/connector/src/control/pause-dispatcher.ts'
import type { PrinterBinding } from '../../packages/connector/src/control/printer-binding.ts'
import { withCollectionHold } from '../../packages/connector/src/control/queue-collection-hold.ts'
import { openQueueCollectionJournal } from '../../packages/connector/src/control/queue-collection-journal.ts'

const binding = Object.freeze({}) as unknown as PrinterBinding
const unmapped = Object.freeze({}) as unknown as PrinterBinding
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
})
function journalPath() {
  const dir = mkdtempSync(join(tmpdir(), 'collection-hold-boundaries-'))
  dirs.push(dir)
  return join(dir, 'queue-collection.json')
}

/** Opens the journal from disk again, as a restarted Connector would. */
function connector(path: string, wallMs = 1_000) {
  const journal = openQueueCollectionJournal(path)
  const sent: [string, Record<string, unknown>][] = []
  const fake: PauseDriver = {
    controls: () => ['pause', 'start_print', 'queue_op'],
    async execute(action, args, request) {
      if (!request.beforeSend()) return { acknowledged: false }
      sent.push([action, args])
      return { acknowledged: true }
    },
    async pauseOnce() {
      return { acknowledged: false }
    },
    async waitForPaused() {
      return null
    },
  }
  const driver = withCollectionHold(fake, {
    journal,
    printerKey: (b) => (b === binding ? 'printer-a' : undefined),
    clock: () => wallMs,
  })
  let guards = 0
  const run = (
    action: ExtendedControlAction,
    args: Record<string, unknown> = {},
    options: { target?: PrinterBinding; beforeSend?: () => boolean } = {},
  ) =>
    driver.execute!(action, args, {
      binding: options.target ?? binding,
      beforeSend: () => {
        guards++
        return options.beforeSend?.() ?? true
      },
      signal: new AbortController().signal,
    })
  return { journal, driver, run, sent, guards: () => guards }
}

/** A journal on disk with one OpenFarm run that ended at 5000. */
async function awaitingJournal() {
  const path = journalPath()
  const first = connector(path)
  await first.run('start_print')
  first.journal.finished('printer-a', 5_000)
  return path
}

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => {
      throw new Error('Expected a refusal')
    },
    (error: unknown) => error,
  )
  expect(error).toBeInstanceOf(DriverRefusalError)
  return error as DriverRefusalError & { resultCode?: string }
}

describe('collection hold boundaries: confirmation identity', () => {
  it('keeps the hold for a malformed, late or unmapped confirmation across reload', async () => {
    const path = await awaitingJournal()
    const before = readFileSync(path, 'utf8')
    const restarted = connector(path)

    for (const args of [
      {},
      { attempt: '' },
      { attempt: ' 5000' },
      { attempt: '05000' },
      { attempt: '-1' },
      { attempt: '5e3' },
      { attempt: '5000.0' },
      { attempt: 5_000 },
      { attempt: null },
      { attempt: ['5000'] },
      { attempt: '5000', printer: 'printer-b' },
      { attempt: '10000000000000000' },
    ])
      expect(
        (await refusal(restarted.run('confirm_collection', args))).refusal,
      ).toBe('state')
    await refusal(
      restarted.run(
        'confirm_collection',
        { attempt: '5000' },
        { target: unmapped },
      ),
    )
    expect(restarted.guards()).toBe(0)

    // Sixteen digits pass the shape check but are not an exact end time.
    expect(
      await restarted.run('confirm_collection', {
        attempt: '9999999999999999',
      }),
    ).toEqual({ acknowledged: false })
    // An older run's confirmation arriving late collects nothing newer.
    await restarted.run('confirm_collection', { attempt: '4999' })

    expect(readFileSync(path, 'utf8')).toBe(before)
    const again = connector(path)
    expect(again.driver.plateStartRefusal!(binding)).toBe('awaiting-collection')
    expect(again.driver.apiCollectionRefusal!(binding, '4999')).toBe(
      'plate-attempt-mismatch',
    )
    expect(again.driver.apiCollectionRefusal!(unmapped, '5000')).toBe(
      'plate-state-uncertain',
    )
    expect(() => again.driver.confirmApiCollection!(unmapped, '5000')).toThrow()
    expect(restarted.sent).toEqual([])
    expect(readFileSync(path, 'utf8')).toBe(before)
  })

  it('does not let an operator acknowledgement resolve an unfinished start', async () => {
    const path = await awaitingJournal()
    const next = connector(path, 6_000)
    await next.run('confirm_collection', { attempt: '5000' })
    await next.run('start_print')

    const restarted = connector(path)
    expect(restarted.driver.apiCollectionRefusal!(binding, '5000')).toBe(
      'plate-state-uncertain',
    )
    // A repeated or invented acknowledgement records no outcome for the start.
    for (const attempt of ['5000', '7000'])
      await restarted.run('confirm_collection', { attempt })

    const again = connector(path)
    expect(again.journal.read('printer-a').dispatchedAt).toBe(6_000)
    expect(again.driver.plateStartRefusal!(binding)).toBe(
      'plate-state-uncertain',
    )
    expect((await refusal(again.run('start_print'))).resultCode).toBeUndefined()
    expect(again.sent).toEqual([])
  })
})

describe('collection hold boundaries: native queue start', () => {
  it('refuses a queue start while the bed awaits collection, until acknowledged', async () => {
    const path = await awaitingJournal()
    const restarted = connector(path, 6_000)

    const error = await refusal(restarted.run('queue_op', { op: 'start' }))
    expect(error.refusal).toBe('state')
    expect(error.resultCode).toBe('awaiting-collection')
    expect(restarted.guards()).toBe(0)
    expect(restarted.sent).toEqual([])

    // Queue edits start nothing, so the hold leaves them available.
    expect(restarted.driver.controls!(binding)).toContain('queue_op')
    const edits = [
      { op: 'add', files: ['next.gcode'] },
      { op: 'jump', job_ids: ['1'] },
      { op: 'remove', job_ids: ['1'] },
      { op: 'pause' },
    ]
    for (const args of edits) await restarted.run('queue_op', args)
    expect(restarted.sent).toEqual(edits.map((args) => ['queue_op', args]))
    expect(restarted.journal.read('printer-a').dispatchedAt).toBeUndefined()

    await restarted.run('confirm_collection', { attempt: '5000' })
    expect(await restarted.run('queue_op', { op: 'start' })).toEqual({
      acknowledged: true,
    })
    expect(restarted.sent.at(-1)).toEqual(['queue_op', { op: 'start' }])
  })

  it('journals a queue start so its run is held after reload', async () => {
    const path = journalPath()
    await connector(path, 1_000).run('queue_op', { op: 'start' })

    const restarted = connector(path)
    expect(restarted.journal.read('printer-a').dispatchedAt).toBe(1_000)
    // Its outcome is unknown until a finished run is observed.
    for (const attempt of [
      () => restarted.run('queue_op', { op: 'start' }),
      () => restarted.run('start_print'),
    ])
      await refusal(attempt())
    expect(restarted.sent).toEqual([])

    restarted.journal.finished('printer-a', 2_000)
    const again = connector(path)
    expect((await refusal(again.run('start_print'))).resultCode).toBe(
      'awaiting-collection',
    )
  })

  it('rechecks at the send boundary and records nothing for an unsent queue start', async () => {
    const path = journalPath()
    const first = connector(path)
    expect(
      await first.run('queue_op', { op: 'start' }, { beforeSend: () => false }),
    ).toEqual({ acknowledged: false })
    expect(first.journal.read('printer-a').dispatchedAt).toBeUndefined()
    // A completion observed between the first check and the send.
    expect(
      await first.run(
        'queue_op',
        { op: 'start' },
        {
          beforeSend: () => {
            first.journal.complete('printer-a', '3000')
            return true
          },
        },
      ),
    ).toEqual({ acknowledged: false })
    expect(first.sent).toEqual([])
  })

  it('refuses a queue start when the journal cannot be written', async () => {
    const path = journalPath()
    const first = connector(path)
    // A directory in the journal's place fails the atomic rename.
    mkdirSync(path)

    await refusal(first.run('queue_op', { op: 'start' }))
    await refusal(first.run('queue_op', { op: 'start' }))
    expect(first.sent).toEqual([])
  })
})
