import type { PrinterState } from '../../../../packages/farm-protocol/src/state.ts'

export interface FarmFanItem {
  id: 'part' | 'aux' | 'chamber'
  label: string
  percent: number
  percentLabel: string
}

export interface FarmLightItem {
  id: 'chamber'
  label: string
  on: boolean
  statusLabel: string
}

export interface FarmEnvironmentView {
  fans: FarmFanItem[]
  light?: FarmLightItem
}

// Same limits as PrinterState. Anything else is an unknown reading and is left
// out, so it is never shown as a percentage or as a switched-off light.
function isFanPercent(value: number | undefined): value is number {
  return (
    value !== undefined && Number.isInteger(value) && value >= 0 && value <= 100
  )
}

export function farmEnvironmentView(
  fans: PrinterState['fans'],
  light: PrinterState['light'],
): FarmEnvironmentView | undefined {
  const fanItems: FarmFanItem[] = []

  const part = fans?.part
  if (isFanPercent(part)) {
    fanItems.push({
      id: 'part',
      label: 'Ventilador da peça',
      percent: part,
      percentLabel: `${part}%`,
    })
  }

  const aux = fans?.aux
  if (isFanPercent(aux)) {
    fanItems.push({
      id: 'aux',
      label: 'Ventilador auxiliar',
      percent: aux,
      percentLabel: `${aux}%`,
    })
  }

  const chamber = fans?.chamber
  if (isFanPercent(chamber)) {
    fanItems.push({
      id: 'chamber',
      label: 'Ventilador da câmara',
      percent: chamber,
      percentLabel: `${chamber}%`,
    })
  }

  let lightItem: FarmLightItem | undefined
  if (typeof light?.chamber === 'boolean') {
    lightItem = {
      id: 'chamber',
      label: 'Luz da câmara',
      on: light.chamber,
      statusLabel: light.chamber ? 'Ligada' : 'Desligada',
    }
  }

  if (fanItems.length === 0 && lightItem === undefined) {
    return undefined
  }

  return {
    fans: fanItems,
    ...(lightItem !== undefined ? { light: lightItem } : {}),
  }
}
