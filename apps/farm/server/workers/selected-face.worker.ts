// SPDX-License-Identifier: AGPL-3.0-or-later
// Bundled with GPL-3.0-only ports from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
// (face-centre, surface-tilt, embedder-frames); their notices travel with the
// built worker.
import { parentPort } from 'node:worker_threads'
import { face_centre } from '../../../../packages/shared/src/orca-embedder/face-centre.ts'
import {
  tilt,
  triangle_normal,
} from '../../../../packages/shared/src/orca-embedder/surface-tilt.ts'
import {
  EdgeIncidenceBudget,
  LogicalLedger,
  SELECTED_FACE_LIMITS,
  SELECTED_FACE_PROTOCOL,
  SelectedFaceRefusal,
  bindingBytes,
  checkShape,
  checkedTriangle,
  copySelection,
  countTriangleEdges,
  isExecuteMessage,
  numbersBytes,
  replyReserveBytes,
  type SelectedFaceBinding,
  type SelectedFaceWorkerReply,
  type Vec3,
  type WorkerRefusalCode,
} from '../utils/library/selected-face-protocol.ts'

/**
 * Disposable selected-face worker: handles exactly one execute message,
 * posts one reply, closes its port and exits. It receives only fresh
 * transferred plate-frame geometry and correlation identity; it has no
 * source token, path, archive bytes, database or network access. The parent
 * terminates it on every terminal path.
 */

function echo(binding: SelectedFaceBinding): SelectedFaceBinding {
  return {
    protocol: SELECTED_FACE_PROTOCOL,
    jobId: binding.jobId,
    contextGeneration: binding.contextGeneration,
    selection: copySelection(binding.selection),
  }
}

/**
 * Pure geometry entry. Repeats shape, number, triangle and edge-budget checks
 * before converting the two typed arrays once to ordinary arrays for the
 * shared helpers. A malformed message throws (the parent reports
 * analysis-unavailable); geometry refusals are fixed-code replies.
 */
export function executeSelectedFace(message: unknown): SelectedFaceWorkerReply {
  if (!isExecuteMessage(message)) throw new TypeError('malformed message')
  const binding = echo(message)
  const refused = (code: WorkerRefusalCode): SelectedFaceWorkerReply => ({
    ...binding,
    kind: 'refused',
    code,
  })
  try {
    const { positions, indices } = message
    const triangles = checkShape(
      positions.length,
      indices.length,
      SELECTED_FACE_LIMITS.maxTriangles,
    )
    if (message.selection.triangleIndex >= triangles)
      throw new TypeError('triangle outside the transferred geometry')
    const ledger = new LogicalLedger()
    // Received arrays, the two ordinary-array copies, envelope and reply.
    ledger.charge(numbersBytes(positions.length))
    ledger.charge(numbersBytes(indices.length))
    ledger.charge(numbersBytes(positions.length))
    ledger.charge(numbersBytes(indices.length))
    ledger.charge(bindingBytes(binding))
    ledger.charge(replyReserveBytes(binding))
    const budget = new EdgeIncidenceBudget(
      SELECTED_FACE_LIMITS.maxEdgeIncidenceCost,
      ledger,
    )
    for (let k = 0; k < triangles; k++)
      countTriangleEdges(budget, checkedTriangle(positions, indices, k))
    budget.release()

    const pos = Array.from(positions)
    const idx = Array.from(indices)
    const [a, b, c] = checkedTriangle(pos, idx, message.selection.triangleIndex)
    const normal = triangle_normal(a, b, c)
    const centre = face_centre(
      pos,
      idx,
      message.selection.triangleIndex,
      normal,
    )
    const out: Vec3 = [normal[0], normal[1], normal[2]]
    return {
      ...binding,
      kind: 'ok',
      normal: out,
      tilt: tilt(normal),
      centre: centre === null ? null : [centre[0], centre[1], centre[2]],
    }
  } catch (error) {
    if (
      error instanceof SelectedFaceRefusal &&
      (error.code === 'degenerate-geometry' ||
        error.code === 'non-finite-number' ||
        error.code === 'limit-exceeded')
    )
      return refused(error.code)
    throw error
  }
}

const port = parentPort
if (port) {
  port.once('message', (message: unknown) => {
    const reply = executeSelectedFace(message)
    port.postMessage(reply)
    port.close()
  })
}
