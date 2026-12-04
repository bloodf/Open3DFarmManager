// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest'
import {
  aggregateAceUnits,
  currentTempFrom,
  humidityFrom,
  minutesFrom,
} from '../../../packages/shared/src/orca-kobra/kobra-ace-environment'

describe('ACE environment source parity', () => {
  it('uses the first non-null measurement even when invalid', () => {
    expect(humidityFrom({ humidity: null, current_humidity: '42.5' })).toBe(
      42.5,
    )
    expect(humidityFrom({ humidity: 'bad', current_humidity: 42 }, 9)).toBe(9)
    expect(currentTempFrom({ current_temp: null, temp: true })).toBe(1)
    expect(currentTempFrom({ temperature: 'Infinity' })).toBeNull()
  })
  it('converts minute boundaries and defaults', () => {
    expect([
      minutesFrom({ t: -1 }, 't'),
      minutesFrom({ t: 1440 }, 't'),
      minutesFrom({ t: 1441 }, 't'),
      minutesFrom({ t: 1470 }, 't'),
      minutesFrom({}, 't', 120),
      minutesFrom({ t: null }, 't', 120),
    ]).toEqual([0, 1440, 24, 25, 120, 0])
  })
  it('sorts units, chooses the first active dryer and preserves omitted previous fields', () => {
    const previous = [
      {
        id: 2,
        auto_feed: true,
        humidity: 1,
        temp: 2,
        status: 1,
        model_id: 3,
        drying: {
          status: 2,
          target_temp: 40,
          duration: 60,
          remain_time: 20,
          humidity: 30,
          current_temp: 35,
        },
      },
    ]
    const [units, primary] = aggregateAceUnits(
      [
        { id: 2 },
        { id: -1 },
        { id: 4 },
        {
          id: 0,
          humidity: 55,
          temp: 26,
          status: 'bad',
          model_id: '7',
          drying_status: {},
          drying_settings: { status: 9 },
        },
        {
          id: 1,
          auto_feed: '1',
          drying_status: { status: 1, duration: 86400, humidity: 'bad' },
          humidity: 45,
        },
      ],
      previous,
    )
    const prior = previous[0]
    const active = units[1]
    const retained = units[2]
    if (!prior || !active || !retained) throw new Error('Expected ACE units')
    expect(units).toEqual([
      {
        id: 0,
        auto_feed: false,
        humidity: 55,
        temp: 26,
        status: null,
        model_id: 7,
        drying: {
          status: 0,
          target_temp: 0,
          duration: 0,
          remain_time: 0,
          humidity: 55,
          current_temp: 26,
        },
      },
      {
        id: 1,
        auto_feed: true,
        humidity: 45,
        temp: null,
        status: null,
        model_id: null,
        drying: {
          status: 1,
          target_temp: 0,
          duration: 1440,
          remain_time: 0,
          humidity: 45,
          current_temp: null,
        },
      },
      {
        id: 2,
        auto_feed: true,
        humidity: null,
        temp: null,
        status: null,
        model_id: null,
        drying: prior.drying,
      },
    ])
    expect(primary).toEqual(active.drying)
    expect(primary).not.toBe(active.drying)
    expect(retained.drying).not.toBe(prior.drying)
    expect(aggregateAceUnits([], [])[1]).toEqual({
      status: 0,
      target_temp: 0,
      duration: 0,
      remain_time: 0,
      humidity: null,
      current_temp: null,
    })
  })
})
