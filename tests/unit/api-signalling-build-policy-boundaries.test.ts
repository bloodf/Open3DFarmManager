import { describe, expect, it } from 'vitest'
import {
  assertSignallingRuntimeBoundary,
  signallingBuildEnabled,
} from '../../apps/farm/server/services/signalling-build-policy.ts'

const flags = [false, true]
const presets = [
  'node-server',
  'unprepared',
  '',
  'node',
  'node-cluster',
  'node-listener',
  'cloudflare-module',
  'Node-Server',
  'node-server ',
]
const builds = flags.flatMap((buildEnabled) =>
  flags.flatMap((nativeWebSocketCompiled) =>
    presets.map((preset) => ({
      buildEnabled,
      nativeWebSocketCompiled,
      preset,
    })),
  ),
)

describe('signalling build opt-in refusals', () => {
  it.each<[string, unknown]>([
    ['empty string', ''],
    ['zero', 0],
    ['false', false],
    ['empty array', []],
    ['array carrying the flag', Object.assign([], { enabled: true })],
    ['function carrying the flag', Object.assign(() => {}, { enabled: true })],
  ])('refuses a malformed container (%s)', (_label, value) => {
    expect(() => signallingBuildEnabled(value)).toThrow(
      'Invalid signalling build configuration',
    )
  })

  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['null', null],
    ['zero', 0],
    ['empty string', ''],
    ['string false', 'false'],
    ['boxed false', Object(false)],
    ['boxed true', Object(true)],
  ])(
    'refuses a present non-boolean flag instead of defaulting (%s)',
    (_label, enabled) => {
      expect(() => signallingBuildEnabled({ enabled })).toThrow(
        'Signalling build opt-in must be a boolean',
      )
    },
  )

  it('never infers opt-in from neighbouring or misspelled fields', () => {
    expect(
      signallingBuildEnabled({
        Enabled: true,
        buildEnabled: true,
        runtimeEnabled: true,
        origin: 'https://farm.example',
      }),
    ).toBe(false)
  })
})

describe('signalling runtime and build cross-field boundary', () => {
  it('admits enabled runtime only when all three build facts hold together', () => {
    const admitted = builds.filter((build) => {
      try {
        assertSignallingRuntimeBoundary({ runtimeEnabled: true, ...build })
        return true
      } catch (error) {
        expect(error).toHaveProperty(
          'message',
          'Signalling requires its bounded node-server build opt-in',
        )
        return false
      }
    })
    expect(admitted).toEqual([
      {
        buildEnabled: true,
        nativeWebSocketCompiled: true,
        preset: 'node-server',
      },
    ])
  })

  it('keeps disabled runtime inert for every build state', () => {
    for (const build of builds)
      expect(() =>
        assertSignallingRuntimeBoundary({ runtimeEnabled: false, ...build }),
      ).not.toThrow()
  })
})
