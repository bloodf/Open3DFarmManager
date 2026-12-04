import { describe, expect, it } from 'vitest'
import { ApiResinReplay } from '../../packages/farm-protocol/src/api-envelope.ts'
import { resinArtifactFormats } from '../../packages/shared/src/print-file/resin-artifacts.ts'
import {
  preflightResinArtifactReplay,
  type ResinArtifactDispatchCapability,
} from '../../packages/shared/src/print-file/resin-replay.ts'

const version = {
  id: '3f0c1d2e-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
  sha256: 'b'.repeat(64),
  filename: 'part.goo',
  profile: 'elegoo:saturn-4-ultra',
}
const capability: ResinArtifactDispatchCapability = {
  assignmentId: 'assignment-a',
  profile: 'elegoo:saturn-4-ultra',
  extensions: ['.goo'],
}
const replay = {
  version,
  requestedVersionId: version.id,
  assignmentId: capability.assignmentId,
  targetProfile: version.profile,
  capabilities: [capability],
}
const receipt = { libraryVersionId: version.id, sha256: version.sha256 }
const unavailable = {
  ...receipt,
  status: 'unsupported',
  reason: 'resin-artifact-dispatch-unavailable',
}

const declared = resinArtifactFormats.flatMap((format) =>
  format.profiles.map((profile) => ({
    extension: format.extension,
    profile,
  })),
)

describe('resin replay support evidence', () => {
  it.each(declared)(
    'needs an advertisement for $extension on $profile despite its declaration',
    ({ extension, profile }) => {
      const input = {
        ...replay,
        version: { ...version, filename: `part${extension}`, profile },
        targetProfile: profile,
      }

      expect(
        preflightResinArtifactReplay({ ...input, capabilities: [] }),
      ).toEqual(unavailable)
      // Eligibility carries no hardware or payload verification claim.
      expect(
        preflightResinArtifactReplay({
          ...input,
          capabilities: [
            {
              assignmentId: replay.assignmentId,
              profile,
              extensions: [extension],
            },
          ],
        }),
      ).toStrictEqual({ ...receipt, status: 'eligible', extension, plate: 1 })
    },
  )

  it.each<[string, ResinArtifactDispatchCapability]>([
    [
      'a sibling extension of the same family',
      { ...capability, extensions: ['.ctb'] },
    ],
    ['no extension', { ...capability, extensions: [] }],
    [
      'a sibling model of the same family',
      { ...capability, profile: 'elegoo:saturn-4-ultra-16k' },
    ],
    ['another assignment', { ...capability, assignmentId: 'assignment-b' }],
  ])('does not qualify from an advertisement for %s', (_label, advertised) => {
    expect(
      preflightResinArtifactReplay({ ...replay, capabilities: [advertised] }),
    ).toEqual(unavailable)
  })

  it('does not assemble a qualification from partial advertisements', () => {
    expect(
      preflightResinArtifactReplay({
        ...replay,
        capabilities: [
          { ...capability, assignmentId: 'assignment-b' },
          { ...capability, profile: 'elegoo:mars-5-ultra' },
          { ...capability, extensions: ['.ctb'] },
        ],
      }),
    ).toEqual(unavailable)
  })

  it('does not infer the target profile from the file or the advertisement', () => {
    expect(
      preflightResinArtifactReplay({ ...replay, targetProfile: null }),
    ).toEqual(unavailable)
  })

  it('refuses a target of another model even when that model is advertised', () => {
    const targetProfile = 'elegoo:mars-5-ultra'

    expect(
      preflightResinArtifactReplay({
        ...replay,
        targetProfile,
        capabilities: [{ ...capability, profile: targetProfile }],
      }),
    ).toEqual({ ...receipt, status: 'rejected', reason: 'profile-mismatch' })
  })

  it.each([
    ['part.goo', 'anycubic:photon-p1-max', 'profile-mismatch'],
    ['part.pm99', 'elegoo:saturn-4-ultra', 'unsupported-format'],
    ['part.goo.zip', 'elegoo:saturn-4-ultra', 'unsupported-format'],
    ['part', 'elegoo:saturn-4-ultra', 'unsupported-format'],
    ['.goo', 'elegoo:saturn-4-ultra', 'unsupported-format'],
  ])(
    'does not let an advertisement widen the format table for %s on %s',
    (filename, profile, reason) => {
      const claimed = {
        assignmentId: replay.assignmentId,
        profile,
        extensions: ['.goo', '.pm99', '.zip', ''],
      } as unknown as ResinArtifactDispatchCapability

      expect(
        preflightResinArtifactReplay({
          ...replay,
          version: { ...version, filename, profile },
          targetProfile: profile,
          capabilities: [claimed],
        }),
      ).toEqual({ ...receipt, status: 'rejected', reason })
    },
  )

  it.each([0, 2, 1.5, -1, Number.NaN, null, '1'])(
    'refuses plate %j',
    (plate) => {
      expect(
        preflightResinArtifactReplay({ ...replay, plate: plate as number }),
      ).toEqual({ ...receipt, status: 'rejected', reason: 'plate-mismatch' })
    },
  )
})

describe('resin replay identity', () => {
  it.each([
    '',
    version.id.toUpperCase(),
    ` ${version.id}`,
    `${version.id}\n`,
    version.id.slice(0, -1),
  ])(
    'refuses requested version %j without echoing a receipt',
    (requestedVersionId) => {
      // The identity is checked first, so an unusable file cannot mask it.
      expect(
        preflightResinArtifactReplay({
          ...replay,
          requestedVersionId,
          version: { ...version, filename: 'part.pm99' },
        }),
      ).toStrictEqual({ status: 'rejected', reason: 'version-mismatch' })
    },
  )

  const args = {
    sha256: version.sha256,
    versionId: version.id,
    filename: version.filename,
    profile: version.profile,
    plate: 1,
  }
  const action = (overrides: Record<string, unknown>) => ({
    action: 'start_library_print',
    args: { ...args, ...overrides },
  })

  it('admits a well-formed signed replay action', () => {
    expect(ApiResinReplay.safeParse(action({})).success).toBe(true)
  })

  it.each<[string, Record<string, unknown>]>([
    ['a missing version', { versionId: undefined }],
    ['a non-UUID version', { versionId: 'latest' }],
    ['an uppercase version', { versionId: version.id.toUpperCase() }],
    ['a missing digest', { sha256: undefined }],
    ['a short digest', { sha256: 'b'.repeat(63) }],
    ['a long digest', { sha256: 'b'.repeat(65) }],
    ['an uppercase digest', { sha256: 'B'.repeat(64) }],
    ['a non-hex digest', { sha256: 'g'.repeat(64) }],
    ['an empty filename', { filename: '' }],
    ['an oversized filename', { filename: `${'a'.repeat(252)}.goo` }],
    ['a path in the filename', { filename: '../part.goo' }],
    ['a Windows path in the filename', { filename: 'dir\\part.goo' }],
    ['a control character in the filename', { filename: 'part\n.goo' }],
    ['an empty profile', { profile: '' }],
    ['another plate', { plate: 2 }],
    ['a textual plate', { plate: '1' }],
    ['an unsigned extra argument', { url: 'https://example.invalid/part.goo' }],
  ])('refuses %s before preflight', (_label, overrides) => {
    expect(ApiResinReplay.safeParse(action(overrides)).success).toBe(false)
  })
})
