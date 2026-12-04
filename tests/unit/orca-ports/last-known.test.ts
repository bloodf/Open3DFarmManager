import { describe, expect, it } from 'vitest'
import {
  lastKnownStateAgeLabel,
  lastKnownStateAgeSeconds,
  offlineCards,
  parseLastKnownStates,
} from '../../../apps/farm/app/composables/useLastKnownStates-core.ts'
import { formatJobTime } from '../../../apps/farm/app/utils/farm-job-view.ts'

describe('last known observation presentation', () => {
  it('keeps the source time boundaries explicit in Portuguese', () => {
    const now = 7 * 24 * 60 * 60 * 1000
    expect(lastKnownStateAgeLabel(now, now)).toBe('Observação com 0 s')
    expect(lastKnownStateAgeLabel(now - 59_999, now)).toBe(
      'Observação com 59 s',
    )
    expect(lastKnownStateAgeLabel(now - 60_000, now)).toBe(
      'Observação com 1 min',
    )
    expect(lastKnownStateAgeLabel(now - 3_600_000, now)).toBe(
      'Observação com 1 h',
    )
    expect(lastKnownStateAgeLabel(now - 86_400_000, now)).toBe(
      'Observação com mais de 24 h. Estado possivelmente desatualizado.',
    )
    expect(lastKnownStateAgeLabel(0, now)).toBe(
      'Observação com mais de 24 h. Estado possivelmente desatualizado.',
    )
  })

  it('does not describe future or invalid observations as current', () => {
    expect(lastKnownStateAgeSeconds(1001, 1000)).toBeNull()
    expect(lastKnownStateAgeLabel(1001, 1000)).toBe(
      'Idade da observação não confirmada',
    )
    expect(lastKnownStateAgeLabel(Number.NaN, 1000)).toBe(
      'Idade da observação não confirmada',
    )
    expect(lastKnownStateAgeLabel(0, Number.POSITIVE_INFINITY)).toBe(
      'Idade da observação não confirmada',
    )
  })

  it('keeps absent readings unknown and suppresses cached cards owned by live connections', () => {
    const result = parseLastKnownStates({
      states: [
        {
          assignmentId: 'a',
          printerKey: 'synthetic',
          state: 'printing',
          temperatures: {},
          observedAt: 0,
        },
      ],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('synthetic fixture rejected')
    expect(result.states[0]?.temperatures.toolCelsius).toBeUndefined()
    expect(result.states[0]?.progress).toBeUndefined()
    expect(
      offlineCards(
        [{ assignment: { assignmentId: 'a' }, connection: 'authenticated' }],
        result.states,
      ),
    ).toEqual([])
    expect(
      offlineCards(
        [{ assignment: { assignmentId: 'a' }, connection: 'offline' }],
        result.states,
      ),
    ).toEqual(result.states)
  })

  it('formats elapsed print duration without inventing missing values', () => {
    expect(formatJobTime(0)).toBe('0 h 0 min')
    expect(formatJobTime(3660)).toBe('1 h 1 min')
    expect(formatJobTime(undefined)).toBeUndefined()
    expect(formatJobTime(-1)).toBeUndefined()
  })
})
