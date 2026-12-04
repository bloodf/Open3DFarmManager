import { describe, expect, it } from 'vitest'
import {
  checkSignallingWireClock,
  SIGNALLING_CLOCK_SKEW_MS,
  signallingClockSample,
  signallingReadBudget,
  signallingRemaining,
  type SignallingClockSample,
  type SignallingReadBudget,
} from '../../apps/farm/server/services/signalling-clock'

const start: SignallingClockSample = { wall: 100_000, monotonic: 1000 }
const end: SignallingClockSample = { wall: 100_500, monotonic: 1500 }
const fixedClock = (wall: number, monotonic: number) => ({
  wall: () => wall,
  monotonic: () => monotonic,
})
const budget = (): SignallingReadBudget =>
  signallingReadBudget({
    start,
    end,
    observedAt: 100_400,
    validUntil: 200_000,
  })

const corruptSamples: SignallingClockSample[] = [
  { wall: 100_500, monotonic: Number.NaN },
  { wall: Number.NaN, monotonic: 1500 },
  { wall: 100_500, monotonic: Number.POSITIVE_INFINITY },
  { wall: Number.POSITIVE_INFINITY, monotonic: 1500 },
  { wall: 100_500.5, monotonic: 1500 },
  { wall: -1, monotonic: 1500 },
  { wall: 100_500, monotonic: -1 },
]

describe('signalling clock sampling', () => {
  it('accepts safe wall and finite fractional monotonic readings', () => {
    expect(signallingClockSample(fixedClock(0, 0))).toEqual({
      wall: 0,
      monotonic: 0,
    })
    expect(signallingClockSample(fixedClock(5, 1.25))).toEqual({
      wall: 5,
      monotonic: 1.25,
    })
  })

  it('rejects nonfinite, negative and unsafe clock readings', () => {
    for (const [wall, monotonic] of [
      [Number.NaN, 1],
      [1, Number.NaN],
      [Number.POSITIVE_INFINITY, 1],
      [1, Number.POSITIVE_INFINITY],
      [-1, 1],
      [1, -0.5],
      [1.5, 1],
      [Number.MAX_SAFE_INTEGER + 1, 1],
    ] as Array<[number, number]>)
      expect(() => signallingClockSample(fixedClock(wall, monotonic))).toThrow(
        'Invalid signalling clock',
      )
  })
})

describe('signalling clock discontinuity boundaries', () => {
  it('accepts drift exactly at the skew limit and rejects one ms past it', () => {
    const atLimit = {
      wall: end.wall + SIGNALLING_CLOCK_SKEW_MS,
      monotonic: end.monotonic,
    }
    expect(
      signallingReadBudget({
        start,
        end: atLimit,
        observedAt: 100_400,
        validUntil: 108_000,
      }).monotonicDeadline,
    ).toBe(1500 + 108_000 - 100_400 - 500)
    expect(() =>
      signallingReadBudget({
        start,
        end: { ...atLimit, wall: atLimit.wall + 1 },
        observedAt: 100_400,
        validUntil: 108_000,
      }),
    ).toThrow('Signalling clock discontinuity')
  })

  it('rejects backward wall and backward monotonic readings', () => {
    expect(() =>
      signallingRemaining({
        anchor: start,
        now: { wall: start.wall - 1, monotonic: start.monotonic },
        authorization: budget(),
      }),
    ).toThrow('Signalling clock discontinuity')
    expect(() =>
      signallingRemaining({
        anchor: start,
        now: { wall: start.wall, monotonic: start.monotonic - 0.001 },
        authorization: budget(),
      }),
    ).toThrow('Signalling clock discontinuity')
  })

  it('fails closed for corrupt directly-constructed samples in every entry point', () => {
    for (const bad of corruptSamples) {
      expect(() =>
        signallingReadBudget({
          start,
          end: bad,
          observedAt: 100_400,
          validUntil: 108_000,
        }),
      ).toThrow()
      expect(() =>
        signallingReadBudget({
          start: bad,
          end,
          observedAt: 100_400,
          validUntil: 108_000,
        }),
      ).toThrow()
      expect(() =>
        signallingRemaining({ anchor: bad, now: end, authorization: budget() }),
      ).toThrow()
      expect(() =>
        signallingRemaining({
          anchor: start,
          now: bad,
          authorization: budget(),
        }),
      ).toThrow()
      expect(() =>
        checkSignallingWireClock({
          requestStart: start,
          responseEnd: bad,
          issuedAt: 100_000,
          expiresAt: 108_000,
        }),
      ).toThrow()
    }
  })

  it('rejects two infinite monotonic readings instead of treating them as zero-length', () => {
    const inf = { wall: 100_000, monotonic: Number.POSITIVE_INFINITY }
    expect(() =>
      signallingRemaining({
        anchor: inf,
        now: { ...inf, wall: 100_100 },
        authorization: budget(),
      }),
    ).toThrow()
  })
})

describe('signalling expiration boundaries', () => {
  it('rejects a read budget that leaves exactly zero ms after transit', () => {
    expect(() =>
      signallingReadBudget({
        start,
        end,
        observedAt: 100_400,
        validUntil: 100_900,
      }),
    ).toThrow('Signalling authorization expired in transit')
    expect(
      signallingReadBudget({
        start,
        end,
        observedAt: 100_400,
        validUntil: 100_901,
      }).monotonicDeadline,
    ).toBe(1501)
  })

  it('rejects nonfinite or unsafe DB interval bounds', () => {
    for (const [observedAt, validUntil] of [
      [Number.NaN, 108_000],
      [100_400, Number.NaN],
      [100_400, Number.POSITIVE_INFINITY],
      [100_400.5, 108_000],
      [100_400, 100_400],
    ] as Array<[number, number]>)
      expect(() =>
        signallingReadBudget({ start, end, observedAt, validUntil }),
      ).toThrow('Invalid signalling DB time interval')
  })

  it('treats remaining exactly zero as expired and one ms as live', () => {
    const authorization = budget()
    expect(() =>
      signallingRemaining({
        anchor: start,
        now: { wall: 130_000, monotonic: 31_000 },
        authorization,
      }),
    ).toThrow('Signalling authorization expired')
    expect(
      signallingRemaining({
        anchor: start,
        now: { wall: 129_999, monotonic: 30_999 },
        authorization,
      }),
    ).toEqual({ remaining: 1, monotonicDeadline: 31_000 })
  })

  it('fails closed when a stored deadline is NaN instead of returning NaN', () => {
    expect(() =>
      signallingRemaining({
        anchor: start,
        now: end,
        authorization: { ...budget(), monotonicDeadline: Number.NaN },
      }),
    ).toThrow()
    expect(() =>
      signallingRemaining({
        anchor: start,
        now: end,
        authorization: budget(),
        previousDeadline: Number.NaN,
      }),
    ).toThrow()
  })

  it('never renews past a previous or context deadline', () => {
    expect(
      signallingRemaining({
        anchor: start,
        now: end,
        authorization: budget(),
        previousDeadline: Number.POSITIVE_INFINITY,
      }),
    ).toEqual({ remaining: 29_500, monotonicDeadline: 31_000 })
    expect(() =>
      signallingRemaining({
        anchor: start,
        now: end,
        authorization: budget(),
        previousDeadline: end.monotonic,
      }),
    ).toThrow('Signalling authorization expired')
  })

  it('bounds wire lifetime at 30 s and rejects nonfinite wire times', () => {
    expect(
      checkSignallingWireClock({
        requestStart: start,
        responseEnd: end,
        issuedAt: 100_000,
        expiresAt: 130_000,
      }),
    ).toBe(1500 + 29_500)
    for (const [issuedAt, expiresAt] of [
      [100_000, 130_001],
      [Number.NaN, 108_000],
      [100_000, Number.NaN],
      [100_000, Number.POSITIVE_INFINITY],
      [100_000, 100_000],
    ] as Array<[number, number]>)
      expect(() =>
        checkSignallingWireClock({
          requestStart: start,
          responseEnd: end,
          issuedAt,
          expiresAt,
        }),
      ).toThrow('Invalid signalling wire clock')
    expect(() =>
      checkSignallingWireClock({
        requestStart: start,
        responseEnd: end,
        issuedAt: 100_000,
        expiresAt: 100_500,
      }),
    ).toThrow('Signalling response expired in transit')
  })
})
