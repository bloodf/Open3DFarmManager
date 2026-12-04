export type MotionFactorEdited = { speed: boolean; flow: boolean }

/**
 * Keep each input aligned with printer state until that field is edited. An
 * unreported factor stays blank, so no assumed value is ever submitted.
 */
export function syncMotionFactors(
  edited: MotionFactorEdited,
  speedPct: number | undefined,
  flowPct: number | undefined,
  current: { speed: string; flow: string } = { speed: '', flow: '' },
) {
  return {
    speed: edited.speed ? current.speed : String(speedPct ?? ''),
    flow: edited.flow ? current.flow : String(flowPct ?? ''),
  }
}
