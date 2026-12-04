// `print/report` actions that describe the job. Others (`getSliceParam`, for
// one) answer something else, so their job fields are not evidence. Wire
// evidence: `JOB_ACTIONS` and `State::on_print` in
// bloodf/OrcaSlicer@d0a76d08d3493352c6c575ee242e2d71356e400e
// src/slic3r/Utils/KobraX.cpp (no hardware qualification).
const jobActions: ReadonlySet<string> = new Set([
  'start',
  'pause',
  'resume',
  'stop',
  'finish',
  'query',
  '',
])

/** A missing action counts as empty; a non-string one is unknown. */
export function isKobraXJobAction(action: unknown) {
  return (
    action === undefined ||
    (typeof action === 'string' && jobActions.has(action))
  )
}
