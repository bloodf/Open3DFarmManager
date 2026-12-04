import { ref } from 'vue'
import { PrinterState } from '../../../packages/farm-protocol/src/state'
import {
  liveConnectionLabel,
  livePrinterStateText,
} from '../../../apps/farm/app/utils/printer-setup-live'
import type { LiveConnection } from '../../../apps/farm/app/utils/printer-setup-state'
import type { FarmObservation } from '../../../apps/farm/app/utils/farm-view'
import {
  choiceDetail,
  choiceLabel,
  hasChoice,
} from '../../../apps/farm/app/utils/orca-printer-identity/choices'
import { describe, expect, it } from 'vitest'
import { printerIdentityView } from '../../../apps/farm/app/utils/printer-identity-view'
import { firmwareView } from '../../../apps/farm/app/utils/farm-firmware-view'

describe('printer identity presentation', () => {
  it('keeps observed identity distinct from catalog matching', () => {
    const view = printerIdentityView({ vendor: 'Bambu Lab', model: ' P2S ' })
    expect(view.model).toBe('P2S')
    expect(view.firmware).toBe('não identificado')
    expect(view.compatibility?.label).toBe('Bambu Lab P2S')
    expect(view.compatibility?.href).toBe('/compatibilidade#bambu-p2s')
  })

  it('does not infer a model or firmware from an unknown identity', () => {
    expect(printerIdentityView({ vendor: 'Desconhecido', model: ' ' })).toEqual(
      {
        model: 'não identificado',
        firmware: 'não identificado',
        compatibility: null,
      },
    )
    expect(firmwareView(undefined, null).current).toBe('não identificado')
  })

  it('uses reported firmware before the identity fallback', () => {
    expect(firmwareView({ current: ' 2.0 ' }, '1.0').current).toBe('2.0')
    expect(firmwareView({ current: ' ' }, ' 1.0 ').current).toBe('1.0')
  })
})

describe('source printer selection parity', () => {
  it('offers a choice only for two or more entries', () => {
    expect(hasChoice(null)).toBe(false)
    expect(hasChoice([{ id: 'a' }])).toBe(false)
    expect(hasChoice([{ id: 'a' }, { id: 'b' }])).toBe(true)
  })

  it('disambiguates duplicate names and prefers detail over address', () => {
    const choices = [
      {
        id: 'a',
        name: ' Oficina ',
        detail: ' impressora-a ',
        address: 'unused',
      },
      { id: 'b', name: 'oficina', address: ' impressora-b ' },
      { id: 'c', name: 'Outra' },
    ]
    expect(choiceLabel(choices, choices[0]!)).toBe(' Oficina  · impressora-a')
    expect(choiceLabel(choices, choices[1]!)).toBe('oficina · impressora-b')
    expect(choiceLabel(choices, choices[2]!)).toBe('Outra')
    expect(choiceDetail({ id: 'd', name: 'Sem detalhe' })).toBe('')
  })
})

describe('live identity context', () => {
  it('distinguishes no observation from a disconnected historical observation', () => {
    const view = {
      liveConnections: ref<Record<string, LiveConnection>>({ a: 'closed' }),
      liveObservations: ref<Record<string, FarmObservation>>({}),
      liveTick: ref({ wall: Date.now(), mono: performance.now() }),
    }
    expect(liveConnectionLabel(view, 'a')).toBe('Conexão direta indisponível')
    expect(livePrinterStateText(view, 'a')).toBe('Nenhum estado recebido')
    view.liveObservations.value.a = {
      state: PrinterState.parse({
        printerKey: 'synthetic',
        state: 'idle',
        progress: 0,
        observedAt: Date.now(),
      }),
      received: { wall: Date.now(), mono: performance.now() },
      sourceClockComparable: false,
      historical: true,
    }
    expect(liveConnectionLabel(view, 'a')).toBe(
      'Conexão direta indisponível. Exibindo a última observação.',
    )
    expect(livePrinterStateText(view, 'a')).toBe('Ociosa (desatualizado)')
  })
})
