// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  describeKobraXNativeError,
  validateKobraXTargetInput,
} from '../../../apps/farm/app/utils/kobralink-onboarding.ts'

describe('Kobra X setup source parity and registration boundaries', () => {
  it('accepts a trimmed LAN address and targets the printer directly', () => {
    const result = validateKobraXTargetInput({ ipv4: ' 192.168.1.50 ' })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.error)
    expect(result.target).toMatchObject({
      backend: 'kobra-x',
      endpoint: { ipv4: '192.168.1.50', port: 18910 },
    })
  })

  it.each([
    '',
    'http://192.168.1.50/path',
    '192.168.1.50:18910',
    '192.168.001.50',
    '192.168.1.0',
    '192.168.1.255',
    '172.32.0.1',
    '8.8.8.8',
  ])('rejects an invalid or unauthorized address: %s', (ipv4) => {
    expect(validateKobraXTargetInput({ ipv4 }).ok).toBe(false)
  })

  it.each(['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.1.50'])(
    'accepts a private LAN address: %s',
    (ipv4) => {
      expect(validateKobraXTargetInput({ ipv4 }).ok).toBe(true)
    },
  )

  it('explains an unavailable printer without claiming a connection', () => {
    expect(describeKobraXNativeError('bridge-unavailable')).toBe(
      'Kobra X inacessível pelo Connector (HTTP 18910 ou MQTT 9883). Confira o IPv4, a rede do Connector e se o Modo LAN está ativo na impressora. Nenhuma atribuição foi ativada.',
    )
    expect(describeKobraXNativeError('unknown')).toBeNull()
  })
})
