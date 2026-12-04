import test from 'node:test'
import assert from 'node:assert/strict'
import {
  printerDetailHref,
  wallCardProps,
} from '../../apps/farm/app/utils/farm-wall-card.ts'
import type { FarmAlert } from '../../apps/farm/app/utils/farm-alerts.ts'
import type {
  FarmObservation,
  FarmRow,
} from '../../apps/farm/app/utils/farm-view.ts'

// The wall card module only projects an already parsed row. Frame parsing and
// the pt-BR state, progress and temperature labels live elsewhere; here the
// contract is that nothing is added to what the row carries.

const assignment: FarmRow['assignment'] = {
  assignmentId: '00000000-0000-4000-8000-000000000001',
  agentId: '00000000-0000-4000-8000-000000000002',
  printerKey: 'synthetic-printer',
  status: 'active',
  connectorStatus: 'approved',
}

function row(
  patch: Partial<FarmRow['assignment']> = {},
  observation: FarmObservation | null = null,
  connection: FarmRow['connection'] = 'authenticated',
): FarmRow {
  return {
    assignment: { ...assignment, ...patch },
    connection,
    observation,
    localOrigin: null,
  }
}

function observation(
  state: Partial<FarmObservation['state']> = {},
  historical = false,
): FarmObservation {
  return {
    state: {
      printerKey: 'synthetic-printer',
      state: 'unknown',
      observedAt: 1000,
      ...state,
    } as FarmObservation['state'],
    received: { wall: 1000, mono: 0 },
    sourceClockComparable: false,
    historical,
  }
}

/** Frozen all the way down, so any write by the projection throws. */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

test('a row without a status frame stays without an observation', () => {
  const props = wallCardProps(row(), [])

  assert.deepStrictEqual(props, {
    name: 'synthetic-printer',
    detailHref: '/impressoras/synthetic-printer',
    group: undefined,
    location: undefined,
    observation: null,
    alerts: [],
  })
})

test('an incomplete frame gains no completion, temperature or target', () => {
  const incomplete = deepFreeze(observation())
  const before = structuredClone(incomplete)
  const props = wallCardProps(row({}, incomplete), [])

  assert.equal(props.observation, incomplete)
  assert.deepStrictEqual(props.observation, before)
  for (const key of [
    'progress',
    'estimatedRemainingSeconds',
    'toolTemperatureCelsius',
    'bedTemperatureCelsius',
    'filename',
    'materials',
  ])
    assert.equal(key in incomplete.state, false, key)
  for (const key of [
    'nozzleTarget',
    'bedTarget',
    'thumbnailUrl',
    'progress',
    'activeSpools',
    'bindings',
  ])
    assert.equal(key in props, false, key)
})

test('a job frame at the edges is forwarded without being completed', () => {
  for (const state of [
    { state: 'printing' as const },
    { state: 'printing' as const, progress: 0 },
    { state: 'error' as const, progress: 0.999 },
    { state: 'offline' as const, progress: 1, toolTemperatureCelsius: 0 },
  ]) {
    const frame = deepFreeze(observation(state))
    const before = structuredClone(frame)
    const props = wallCardProps(row({}, frame), [])

    assert.equal(props.observation, frame)
    assert.deepStrictEqual(props.observation, before)
  }
})

test('a last-known frame is not promoted to current', () => {
  const last = deepFreeze(observation({ state: 'printing' }, true))
  const props = wallCardProps(row({}, last, 'closed'), [])

  assert.equal(props.observation, last)
  assert.equal(props.observation?.historical, true)
})

test('the connection phase alone never becomes a readiness claim', () => {
  const expected = wallCardProps(row(), [])

  for (const connection of [
    'unavailable',
    'connecting',
    'verifying',
    'authenticated',
    'closed',
  ] as const)
    assert.deepStrictEqual(
      wallCardProps(row({}, null, connection), []),
      expected,
      connection,
    )
})

test('missing grouping text stays absent and the key names the printer', () => {
  for (const empty of [undefined, null, '']) {
    const props = wallCardProps(
      row({ displayName: empty, groupName: empty, location: empty }),
      [],
    )

    assert.equal(props.name, 'synthetic-printer')
    assert.equal(props.group, undefined)
    assert.equal(props.location, undefined)
  }
})

test('provided names are kept as written and never replace the link key', () => {
  const props = wallCardProps(
    row({ displayName: 'Impressora 0', groupName: '0', location: 'Salão A' }),
    [],
  )

  assert.equal(props.name, 'Impressora 0')
  assert.equal(props.group, '0')
  assert.equal(props.location, 'Salão A')
  assert.equal(props.detailHref, '/impressoras/synthetic-printer')
})

test('alerts are forwarded as given, without adding or dropping any', () => {
  const alert: FarmAlert = {
    id: `${assignment.assignmentId}:error`,
    kind: 'error',
    tone: 'error',
    icon: '!',
    label: 'Erro',
    message: 'Falha sintética',
    targetLabel: 'Ver impressora',
    href: `#printer-${assignment.assignmentId}`,
    agentId: assignment.agentId,
  }
  const alerts = deepFreeze([alert])

  assert.equal(wallCardProps(row(), alerts).alerts, alerts)
  // An error frame does not make the projection invent its own alert.
  assert.deepStrictEqual(
    wallCardProps(row({}, observation({ state: 'error' })), []).alerts,
    [],
  )
})

test('a printer key cannot escape its path segment or inject a query', () => {
  for (const key of [
    'a/b',
    '../outra',
    'a?farm=other',
    'a#fragment',
    'a%2Fb',
    '//example.invalid',
    'Impressora 1 & 2',
    'ç-🖨️',
  ]) {
    const url = new URL(
      printerDetailHref(key, 'farm-a'),
      'https://app.invalid/',
    )
    const segments = url.pathname.split('/')

    assert.equal(url.origin, 'https://app.invalid', key)
    assert.equal(segments.length, 3, key)
    assert.equal(segments[1], 'impressoras', key)
    assert.equal(decodeURIComponent(segments[2]!), key)
    assert.deepStrictEqual([...url.searchParams], [['farm', 'farm-a']], key)
    assert.equal(url.hash, '', key)
  }
})

test('the farm id stays one query value and is omitted when unknown', () => {
  const url = new URL(
    printerDetailHref('p', 'a&farm=b#c'),
    'https://app.invalid/',
  )
  assert.deepStrictEqual([...url.searchParams], [['farm', 'a&farm=b#c']])
  assert.equal(url.hash, '')

  for (const farmId of [undefined, '']) {
    assert.equal(printerDetailHref('p', farmId), '/impressoras/p')
    assert.equal(
      wallCardProps(row(), [], farmId).detailHref.includes('?'),
      false,
    )
  }
  assert.equal(
    wallCardProps(row(), [], 'farm-a').detailHref,
    '/impressoras/synthetic-printer?farm=farm-a',
  )
})
