import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  recordFromRow,
  type ResinLedgerRecord,
  type ResinLedgerRow,
} from '../../apps/farm/server/utils/resin-ledger/record.ts'
import { summarizeResinLedger } from '../../apps/farm/server/utils/resin-ledger/summary.ts'

type Entry = ResinLedgerRecord['entry']

const at = (recordedAt: number, entry: Entry): ResinLedgerRecord => ({
  id: `r${recordedAt}`,
  recordedAt,
  entry,
})
const vat = (name: string): Entry => ({ kind: 'vat', name, source: 'manual' })
const volume = (
  target: 'vat' | 'bottle',
  name: string,
  volumeMl: number,
): Entry => ({ kind: 'volume', target, name, volumeMl, source: 'manual' })
const bottle = (name: string, volumeMl: number | null): Entry => ({
  kind: 'bottle',
  name,
  volumeMl,
  source: 'manual',
})

test('a refilled vat does not inherit the amount read before the refill', () => {
  const summary = summarizeResinLedger([
    at(1, vat('Cuba A')),
    at(2, volume('vat', 'Cuba A', 300)),
    at(3, vat('Cuba A')),
  ])
  assert.equal(summary.vat?.recordedAt, 3)
  assert.equal(summary.vatVolumeMl, null)
})

test('a reinstalled vat stays unknown until it is read again', () => {
  const records = [
    at(1, vat('Cuba A')),
    at(2, volume('vat', 'Cuba A', 300)),
    at(3, vat('Cuba B')),
    at(4, volume('vat', 'Cuba B', 120)),
    at(5, vat('Cuba A')),
  ]
  assert.equal(summarizeResinLedger(records).vatVolumeMl, null)
  assert.deepEqual(
    summarizeResinLedger([...records, at(6, volume('vat', 'Cuba A', 80))])
      .vatVolumeMl,
    { value: 80, source: 'manual', recordedAt: 6 },
  )
})

test('a reading recorded with the vat change itself counts, including zero', () => {
  const summary = summarizeResinLedger([
    { id: 'b', recordedAt: 7, entry: volume('vat', 'Cuba A', 0) },
    { id: 'a', recordedAt: 7, entry: vat('Cuba A') },
  ])
  assert.deepEqual(summary.vatVolumeMl, {
    value: 0,
    source: 'manual',
    recordedAt: 7,
  })
})

test('a volume reading without any vat change names no current vat', () => {
  const summary = summarizeResinLedger([at(1, volume('vat', 'Cuba A', 300))])
  assert.equal(summary.vat, null)
  assert.equal(summary.vatVolumeMl, null)
  assert.deepEqual(summary.bottles, [])
})

test('vat and bottle sharing a name never share an amount', () => {
  const summary = summarizeResinLedger([
    at(1, vat('Cinza')),
    at(2, volume('vat', 'Cinza', 200)),
    at(3, bottle('Cinza', 1000)),
    at(4, volume('bottle', 'Cinza', 900)),
  ])
  assert.equal(summary.vatVolumeMl?.value, 200)
  assert.deepEqual(summary.bottles, [
    { name: 'Cinza', volumeMl: 900, source: 'manual', recordedAt: 4 },
  ])
})

test('repeated readings replace each other and are never added up', () => {
  const records = [
    at(5, volume('bottle', 'B1', 400)),
    at(1, vat('Cuba A')),
    at(4, volume('bottle', 'B1', 400)),
    at(6, volume('bottle', 'B2', 50)),
    at(3, volume('vat', 'Cuba A', 250)),
    at(2, volume('vat', 'Cuba A', 300)),
  ]
  const before = structuredClone(records)
  const summary = summarizeResinLedger(records)
  assert.equal(summary.vatVolumeMl?.value, 250)
  assert.deepEqual(
    summary.bottles.map(({ name, volumeMl }) => [name, volumeMl]),
    [
      ['B1', 400],
      ['B2', 50],
    ],
  )
  assert.deepEqual(summarizeResinLedger(records), summary)
  assert.deepEqual(records, before)
})

test('one printer summary carries nothing into the next one', () => {
  const first = summarizeResinLedger([
    at(1, vat('Cuba A')),
    at(2, volume('vat', 'Cuba A', 300)),
    at(3, bottle('B1', 500)),
    at(4, { kind: 'film', layers: 10, source: 'reported' }),
    at(5, { kind: 'lcd', hours: 2, source: 'manual' }),
  ])
  const second = summarizeResinLedger([at(1, vat('Cuba A'))])
  assert.deepEqual(second, {
    vat: { name: 'Cuba A', source: 'manual', recordedAt: 1 },
    vatVolumeMl: null,
    bottles: [],
    film: null,
    lcd: null,
  })
  assert.equal(first.vatVolumeMl?.value, 300)
})

test('missing, negative and nonfinite stored values never reach a balance', () => {
  const row = (
    recordedAt: number,
    fields: Partial<ResinLedgerRow> & Pick<ResinLedgerRow, 'kind'>,
  ): ResinLedgerRow => ({
    id: `r${recordedAt}`,
    recordedAt,
    target: null,
    name: null,
    volumeMl: null,
    layers: null,
    hours: null,
    source: 'manual',
    ...fields,
  })
  const rows = [
    row(1, { kind: 'vat', name: 'Cuba A' }),
    row(2, { kind: 'volume', target: 'vat', name: 'Cuba A', volumeMl: 100 }),
    row(3, { kind: 'bottle', name: 'B1', volumeMl: 500 }),
    row(4, { kind: 'film', layers: 5 }),
    row(5, { kind: 'lcd', hours: 1 }),
  ]
  let next = 6
  for (const bad of [null, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    rows.push(
      row(next++, {
        kind: 'volume',
        target: 'vat',
        name: 'Cuba A',
        volumeMl: bad,
      }),
      row(next++, {
        kind: 'volume',
        target: 'bottle',
        name: 'B1',
        volumeMl: bad,
      }),
      row(next++, { kind: 'film', layers: bad }),
      row(next++, { kind: 'lcd', hours: bad }),
    )
  }
  // A volume with no target cannot be assigned to a vat or a bottle.
  rows.push(row(next++, { kind: 'volume', name: 'B1', volumeMl: 7 }))

  const summary = summarizeResinLedger(
    rows.flatMap((item) => recordFromRow(item) ?? []),
  )
  assert.equal(summary.vatVolumeMl?.value, 100)
  assert.deepEqual(summary.bottles, [
    { name: 'B1', volumeMl: 500, source: 'manual', recordedAt: 3 },
  ])
  assert.equal(summary.film?.value, 5)
  assert.equal(summary.lcd?.value, 1)
})
