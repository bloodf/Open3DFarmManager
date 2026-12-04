// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
// jobs.py: supported_task / print_job (recheck features before start).
// Upstream license and notices: third_party/orca-ports/kobra-job-readiness/.
import { supportedTask } from '../../../shared/src/orca-kobra/kobra-job-readiness.ts'
import type { KobraXStartOptions } from './files.ts'
import type { KobraXFacts } from './facts.ts'

/** Encode current support observations; unknown flags preserve the chosen defaults. */
export function kobraXStartTaskSettings(
  features: KobraXFacts['features'],
  settings: KobraXStartOptions['settings'] = {},
): Record<string, unknown> {
  const supported = supportedTask(features, {
    auto_leveling: settings.autoLeveling ?? true,
    vibration_compensation: settings.vibrationCompensation,
    flow_calibration: settings.flowCalibration,
    timelapse: settings.timelapse,
  })
  const flag = (option: string) => (supported[option] === true ? 1 : 0)
  return {
    auto_leveling: flag('auto_leveling'),
    ...(settings.vibrationCompensation !== undefined &&
    features.vibration_compensation_support !== false
      ? { vibration_compensation: flag('vibration_compensation') }
      : {}),
    ...(settings.flowCalibration !== undefined &&
    features.flow_calibration_support !== false
      ? { flow_calibration: flag('flow_calibration') }
      : {}),
    ...(settings.timelapse !== undefined &&
    features.camera_timelapse_support !== false
      ? { timelapse: { status: flag('timelapse'), count: 0, type: 64 } }
      : {}),
  }
}
