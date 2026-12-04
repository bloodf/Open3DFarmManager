import assert from 'node:assert/strict'
import test from 'node:test'
import {
  csvToBundleInput,
  parseCsv,
} from '../../apps/farm/server/utils/spool-library-import/csv.ts'
import { normalizeBundle } from '../../apps/farm/server/utils/spool-library-import/bundle.ts'

test('quoted delimiters, escaped quotes and line breaks survive conversion', () => {
  const result = csvToBundleInput(
    'vendors',
    '\ufeffid,name,comment\r\n1,"Acme, Inc.","first\r\nsecond ""quoted"""\r\n',
  )
  assert.deepEqual(result, {
    ok: true,
    input: {
      vendors: [
        { id: '1', name: 'Acme, Inc.', comment: 'first\r\nsecond "quoted"' },
      ],
    },
  })
  if (result.ok) assert.equal(normalizeBundle(result.input).ok, true)
})

test('malformed quoted fields are refused instead of silently changing values', () => {
  for (const csv of [
    'id,name\n1,"open',
    'id,name\n1,un"quoted',
    'id,name\n1,"closed"tail',
    'id,name\n1,"closed""',
  ]) {
    assert.equal(csvToBundleInput('vendors', csv).ok, false, csv)
  }
})

test('row limit applies equally with and without a final newline', () => {
  const accepted = 'id\n' + '1\n'.repeat(49_999) + '1'
  assert.equal(parseCsv(accepted).ok, true)
  for (const ending of ['', '\n']) {
    const result = parseCsv(accepted + '\n1' + ending)
    assert.equal(result.ok, false)
    if (!result.ok)
      assert.equal(result.problem, 'at most 50000 rows are accepted')
  }
})

test('column and row shape bounds and hostile headers remain enforced', () => {
  const headers = ['id', ...Array.from({ length: 79 }, (_, i) => `c${i}`)]
  assert.equal(csvToBundleInput('vendors', headers.join(',')).ok, true)
  assert.equal(
    csvToBundleInput('vendors', [...headers, 'extra'].join(',')).ok,
    false,
  )
  assert.deepEqual(csvToBundleInput('vendors', 'id,name\n1,a,extra'), {
    ok: false,
    problems: [{ path: 'csv.row[1]', problem: 'more cells than columns' }],
  })
  for (const header of [
    'id,id',
    'id,__proto__.x',
    'id,constructor.x',
    'id,prototype.x',
    'id,a..b',
    'name',
  ]) {
    assert.equal(
      csvToBundleInput('vendors', header + '\n1,x').ok,
      false,
      header,
    )
  }
  assert.equal(Object.prototype.hasOwnProperty.call({}, 'x'), false)
})

test('CSV conversion does not bypass bundle data validation', () => {
  const result = csvToBundleInput('vendors', 'id,name\n1,')
  assert.equal(result.ok, true)
  if (result.ok) assert.equal(normalizeBundle(result.input).ok, false)
})
