import { describe, expect, it } from 'vitest'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import {
  configurationFrameTargetHash,
  decodeConfigurationRequest,
  encodeConfigurationRequest,
} from '../../packages/farm-protocol/src/configuration-frames.ts'

const common = {
  v: 1,
  protocol: 'config-v1',
  request_id: '99999999-9999-4999-8999-999999999999',
  operation_id: '88888888-8888-4888-8888-888888888888',
  expected_revision: 4,
}
const target = {
  v: 1,
  protocol: 'config-v1',
  backend: 'kobralink-anycubic',
  model: { family: 'anycubic-kobra-x', provisional: true },
  endpoint: { ipv4: '192.168.1.50', port: 7125 },
  device_id: 'kobra-x-0001',
  bridge: { kind: 'connector-managed' },
}
const targetHash = 'A'.repeat(43)
const receiptHash = 'B'.repeat(42) + 'A'
const frames = [
  { ...common, type: 'prepare', target },
  {
    ...common,
    type: 'commit',
    target_sha256: targetHash,
    prepared_receipt_sha256: receiptHash,
  },
  { ...common, type: 'status', target_sha256: targetHash },
  { ...common, type: 'cancel', target_sha256: targetHash },
]

describe('configuration request boundaries', () => {
  it('preserves authority fields at the revision endpoints and refuses invalid revisions for every action', () => {
    for (const frame of frames) {
      for (const expected_revision of [0, 2_147_483_646]) {
        const input = { ...frame, expected_revision }
        expect(
          decodeConfigurationRequest(encodeConfigurationRequest(input)),
        ).toEqual(input)
      }
      for (const expected_revision of [-1, 2_147_483_647, 1.5, '4', null]) {
        const input = { ...frame, expected_revision }
        expect(() => encodeConfigurationRequest(input)).toThrow()
        expect(() => decodeConfigurationRequest(canonicalize(input))).toThrow()
      }
    }
  })

  it('refuses action payload substitution rather than discarding authority fields', async () => {
    const commit = frames[1]!
    expect(await configurationFrameTargetHash(commit)).toBe(receiptHash)
    for (const input of [
      { ...commit, type: 'status' },
      { ...commit, type: 'cancel' },
      { ...frames[2], type: 'commit' },
      { ...frames[0], target_sha256: targetHash },
      { ...frames[2], target },
    ]) {
      expect(() => encodeConfigurationRequest(input)).toThrow()
      expect(() => decodeConfigurationRequest(canonicalize(input))).toThrow()
      await expect(configurationFrameTargetHash(input)).rejects.toThrow()
    }
  })
})
