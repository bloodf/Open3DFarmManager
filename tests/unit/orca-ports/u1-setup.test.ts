// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { describe, expect, it } from 'vitest'
import {
  validateMoonrakerTargetInput,
  describeMoonrakerConfigurationError,
} from '../../../apps/farm/app/utils/moonraker-onboarding.ts'

describe('U1 address forms in Moonraker setup', () => {
  it.each([
    ['192.168.1.5', 'http://192.168.1.5'],
    ['u1.lan', 'http://u1.lan'],
    ['http://u1.lan:80/', 'http://u1.lan'],
    ['HTTPS://u1.example.com', 'https://u1.example.com'],
    ['https://u1.example.com:8443/', 'https://u1.example.com:8443'],
    ['http://[fd00::5]:7125', 'http://[fd00::5]:7125'],
  ])('normalizes %s', (origin, expected) => {
    const result = validateMoonrakerTargetInput({ origin })
    expect(result.ok && result.target.origin).toBe(expected)
  })
  it.each([
    '',
    'ftp://u1.lan',
    'http://u1.lan:port',
    'https://',
    'https://u1.example.com/u1/',
    'http://user:pass@u1.lan',
    'u1.lan?x=1',
  ])('rejects unsupported or unsafe address %s', (origin) => {
    expect(validateMoonrakerTargetInput({ origin }).ok).toBe(false)
  })
  it('rejects mixed credential methods without exposing secrets', () => {
    const result = validateMoonrakerTargetInput({
      origin: 'u1.lan',
      apiKey: 'secret',
      username: 'user',
      password: 'password',
    })
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result)).not.toContain('secret')
    expect(JSON.stringify(result)).not.toContain('password')
  })
  it('presents known connector diagnostics without raw errors', () => {
    expect(
      describeMoonrakerConfigurationError('moonraker-invalid-response'),
    ).toBe(
      'O Moonraker retornou uma resposta incompatível. Nenhuma impressora foi ativada.',
    )
    expect(describeMoonrakerConfigurationError('unrecognized')).toBeNull()
  })
})
