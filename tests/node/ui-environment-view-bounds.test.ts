import { test } from 'node:test'
import assert from 'node:assert/strict'
import { farmEnvironmentView } from '../../apps/farm/app/utils/farm-environment-view.ts'

type Fans = Parameters<typeof farmEnvironmentView>[0]
type Light = Parameters<typeof farmEnvironmentView>[1]

const fanIds = ['part', 'aux', 'chamber'] as const

// Values the PrinterState contract (integer, 0 to 100) refuses. The casts below
// let them reach the view as unvalidated runtime input would.
const invalidPercents: unknown[] = [
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  -Number.MAX_VALUE,
  Number.MAX_VALUE,
  -1,
  101,
  -Number.MIN_VALUE,
  100.000001,
  0.5,
  null,
  '50',
  '',
  true,
  {},
]

const invalidLights: unknown[] = [
  null,
  0,
  1,
  Number.NaN,
  '',
  'false',
  'true',
  {},
]

test('an invalid fan reading alone yields no environment view', () => {
  for (const id of fanIds)
    for (const value of invalidPercents)
      assert.equal(
        farmEnvironmentView({ [id]: value } as Fans, undefined),
        undefined,
        `${id}=${String(value)}`,
      )
})

test('an invalid fan reading does not hide the valid readings beside it', () => {
  for (const id of fanIds)
    for (const value of invalidPercents) {
      const view = farmEnvironmentView(
        { part: 10, aux: 20, chamber: 30, [id]: value } as Fans,
        { chamber: false },
      )
      assert.deepEqual(
        view?.fans.map((fan) => fan.id),
        fanIds.filter((other) => other !== id),
        `${id}=${String(value)}`,
      )
      for (const fan of view?.fans ?? [])
        assert.equal(fan.percentLabel, `${fan.percent}%`)
      assert.equal(view?.light?.statusLabel, 'Desligada')
    }
})

test('every integer percent from 0 to 100 is shown unchanged', () => {
  for (const id of fanIds)
    for (let percent = 0; percent <= 100; percent += 1) {
      const view = farmEnvironmentView({ [id]: percent }, undefined)
      assert.equal(view?.fans.length, 1)
      assert.equal(view?.fans[0]?.id, id)
      assert.equal(view?.fans[0]?.percent, percent)
      assert.equal(view?.fans[0]?.percentLabel, `${percent}%`)
    }
})

test('negative zero is displayed as a plain 0%', () => {
  const view = farmEnvironmentView({ part: -0 }, undefined)
  assert.equal(view?.fans[0]?.percentLabel, '0%')
})

test('a non-boolean light reading is never reported as on or off', () => {
  for (const value of invalidLights) {
    const light = { chamber: value } as Light
    assert.equal(
      farmEnvironmentView(undefined, light),
      undefined,
      String(value),
    )
    const view = farmEnvironmentView({ part: 40 }, light)
    assert.equal(view?.fans.length, 1)
    assert.equal(view !== undefined && 'light' in view, false, String(value))
  }
})

test('absent containers and fields yield no invented readings', () => {
  const absentFans = [undefined, null, {}, { part: undefined }] as Fans[]
  const absentLights = [undefined, null, {}, { chamber: undefined }] as Light[]
  for (const fans of absentFans)
    for (const light of absentLights)
      assert.equal(farmEnvironmentView(fans, light), undefined)
})

test('a later call keeps no readings from an earlier one', () => {
  assert.ok(farmEnvironmentView({ part: 80 }, { chamber: true }))
  assert.equal(farmEnvironmentView(undefined, undefined), undefined)
  assert.deepEqual(farmEnvironmentView({ aux: 5 }, undefined), {
    fans: [
      {
        id: 'aux',
        label: 'Ventilador auxiliar',
        percent: 5,
        percentLabel: '5%',
      },
    ],
  })
})
