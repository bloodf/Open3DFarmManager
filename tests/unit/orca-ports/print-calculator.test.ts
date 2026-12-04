import { describe, expect, it } from 'vitest'
import {
  calculate,
  type CostInput,
} from '../../../apps/farm/app/utils/print-calculator/cost'

const input: CostInput = {
  materials: [{ name: 'PLA', pricePerKg: 130, grams: 20 }],
  printMinutes: 120,
  unitsPerPrint: 1,
  printerWatts: 120,
  kwhPrice: 0.95,
  printerCost: 3000,
  lifetimeHours: 4000,
  maintenancePerHour: 0.3,
  failurePct: 5,
  prepMinutes: 5,
  postMinutes: 10,
  laborPerHour: 25,
  packaging: 1.5,
  taxPct: 0,
  pricing: { mode: 'markup', pct: 100 },
  channel: { id: 'own', name: 'Site próprio', feePct: 0, feeFixed: 0 },
}
describe('Orca print cost parity', () => {
  it('calculates the source default example', () => {
    const result = calculate(input)
    expect(result.unitCost).toBeCloseTo(12.937368421052632, 10)
    expect(result.price).toBeCloseTo(25.874736842105264, 10)
  })
  it('splits print costs among pieces and refuses impossible fees', () => {
    const result = calculate({
      ...input,
      unitsPerPrint: 2,
      channel: { ...input.channel, feePct: 100 },
    })
    expect(result.lines[0]?.value).toBeCloseTo(1.3)
    expect(result.price).toBeNull()
  })
})
