import { formatDuration } from './ui-format.ts'
import type { PrinterState } from '../../../../packages/farm-protocol/src/state.ts'

export function formatJobTime(seconds: number | undefined): string | undefined {
  return formatDuration(seconds, 'hour-minute')
}

function isLayerCount(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0
}

export function farmJobView(state: PrinterState) {
  return {
    filename: state.filename || undefined,
    layer:
      isLayerCount(state.currentLayer) && isLayerCount(state.totalLayer)
        ? `${state.currentLayer}/${state.totalLayer}`
        : undefined,
    elapsed: formatJobTime(state.printDuration),
    remaining: formatJobTime(state.estimatedRemainingSeconds),
  }
}
