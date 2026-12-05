import { describe, it } from 'node:test'
import { deepStrictEqual } from 'node:assert/strict'
import { filamentAmountView } from '../../apps/farm/app/utils/filament-amount-view.ts'

describe('filament amount view', () => {
  it('shows remaining grams without an initial weight, including zero', () => {
    deepStrictEqual(
      filamentAmountView({ label: 'Slot 1', spoolmanRemainingWeight: 250 }),
      { fraction: null, text: '250 g restantes' },
    )
    deepStrictEqual(
      filamentAmountView({ label: 'Slot 1', spoolmanRemainingWeight: 0 }),
      { fraction: null, text: '0 g restantes' },
    )
  })
  it('preserves the weight-based fraction', () => {
    deepStrictEqual(
      filamentAmountView({
        label: 'Slot 1',
        spoolmanRemainingWeight: 250,
        spoolmanInitialWeight: 1000,
        remainingPercent: 80,
      }),
      { fraction: 0.25, text: '250 g de 1.000 g (25%)' },
    )
  })
  it('keeps percentages independent of remaining grams', () => {
    deepStrictEqual(
      filamentAmountView({
        label: 'Slot 1',
        spoolmanRemainingWeight: 250,
        spoolmanRemainingPercent: 40,
        remainingPercent: 80,
      }),
      {
        fraction: 0.4,
        text: '250 g restantes; 40%, informado pelo Spoolman',
      },
    )
    deepStrictEqual(
      filamentAmountView({ label: 'Slot 1', remainingPercent: 80 }),
      { fraction: 0.8, text: '80%, informado pela impressora' },
    )
  })
  it('treats missing and invalid weights as unknown', () => {
    for (const value of [undefined, null, -1, NaN, Infinity]) {
      deepStrictEqual(
        filamentAmountView({ label: 'Slot 1', spoolmanRemainingWeight: value }),
        { fraction: null, text: 'Quantidade desconhecida' },
      )
    }
    deepStrictEqual(filamentAmountView(null), {
      fraction: null,
      text: 'Quantidade desconhecida',
    })
  })
})
