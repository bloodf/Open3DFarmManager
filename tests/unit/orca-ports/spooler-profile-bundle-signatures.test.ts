import { describe, expect, it } from 'vitest'
import { bundleSignatures } from '../../../packages/shared/src/orca-spooler/spooler-profile-bundle-signatures'

const digest =
  'f9e06c8350b485deeb0b6e632f8d266ba399de54ed5e6802451d053650399438'
const profiles = [
  { name: 'b.json', value: { z: 'x' } },
  { name: 'a.json', value: { name: 'Café', values: [1, true, null] } },
]
describe('bundle signatures', () => {
  it('hashes sorted Python JSON and preserves supplied snapshot order and bytes', async () => {
    const bundle = [
      { path: 'filament/b.json', contents: new Uint8Array([0, 255]) },
      { path: 'bundle_metadata.json', contents: new Uint8Array([42]) },
    ]
    expect(
      await bundleSignatures({
        profiles,
        state: `{"hash":"${digest}"}`,
        bundle,
        force: false,
      }),
    ).toEqual({
      kind: 'ok',
      digest,
      syncedDigest: digest,
      changed: false,
      bundle,
    })
  })
  it('distinguishes absent and empty bundles, malformed state, and force', async () => {
    const empty =
      '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a'
    expect(
      await bundleSignatures({
        profiles: [],
        state: '{',
        bundle: null,
        force: false,
      }),
    ).toEqual({
      kind: 'ok',
      digest: empty,
      syncedDigest: '',
      changed: true,
      bundle: null,
    })
    expect(
      await bundleSignatures({
        profiles: [],
        state: `{"hash":"${empty}"}`,
        bundle: [],
        force: true,
      }),
    ).toEqual({
      kind: 'ok',
      digest: empty,
      syncedDigest: empty,
      changed: true,
      bundle: [],
    })
  })
  it('refuses collisions, invalid paths, unsupported values, and bounds', async () => {
    const base = { profiles: [], state: null, bundle: null, force: false }
    expect(
      await bundleSignatures({
        ...base,
        profiles: [
          { name: 'a', value: 1 },
          { name: 'a', value: 2 },
        ],
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid or duplicate profile name' })
    expect(
      await bundleSignatures({
        ...base,
        bundle: [{ path: '../a', contents: new Uint8Array() }],
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid or duplicate bundle path' })
    expect(
      await bundleSignatures({
        ...base,
        profiles: [{ name: 'a', value: 1.5 }],
      }),
    ).toEqual({ kind: 'refused', reason: 'unsupported profile number' })
    expect(
      await bundleSignatures({
        ...base,
        bundle: [{ path: 'a', contents: new Uint8Array(8 * 1024 * 1024) }],
      }),
    ).toEqual({ kind: 'refused', reason: 'byte limit exceeded' })
  })
})
