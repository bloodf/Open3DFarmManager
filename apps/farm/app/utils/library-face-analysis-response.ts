// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  parseSelectedFaceAnalysisResponse,
  sameSelectedFace,
  SELECTED_FACE_ANALYSIS_MAX_BYTES,
  type SelectedFaceAnalysisResponse,
} from '../../../../packages/shared/src/print-file/library-selected-face-analysis.ts'
import type { MeshSelection } from '../../../../packages/shared/src/print-file/library-mesh-selection.ts'
import type { MeshSelectionState } from './library-mesh-selection.ts'
import { readBoundedMeshResponse } from './library-mesh-response.ts'

export type FaceAnalysisState =
  | { status: 'idle'; disabledReason?: string }
  | { status: 'loading' }
  | { status: 'ready'; normal: string; tilt: string; centre: string | null }
  | { status: 'refused' | 'error'; message: string }

export interface FaceAnalysisBody {
  readonly sha256: string
  readonly plate: number
  readonly instanceKey: MeshSelection['instanceKey']
  readonly triangleIndex: number
}
export type FaceAnalysisFetch = (
  url: string,
  body: FaceAnalysisBody,
  signal: AbortSignal,
) => Promise<unknown>

export function createFaceAnalysisFetch(
  request: (
    url: string,
    init: {
      method: 'POST'
      body: FaceAnalysisBody
      signal: AbortSignal
      credentials: 'same-origin'
      redirect: 'error'
      retry: 0
      responseType: 'stream'
      ignoreResponseError: true
    },
  ) => Promise<Response>,
): FaceAnalysisFetch {
  return async (url, body, signal) => {
    const response = await request(url, {
      method: 'POST',
      body,
      signal,
      credentials: 'same-origin',
      redirect: 'error',
      retry: 0,
      responseType: 'stream',
      ignoreResponseError: true,
    })
    return readBoundedMeshResponse(
      response,
      signal,
      SELECTED_FACE_ANALYSIS_MAX_BYTES,
    )
  }
}

type Target = Extract<MeshSelectionState, { status: 'ready' }>
const unavailable = 'A análise de face não está disponível nesta versão.'
const failure = 'Não foi possível analisar esta face. Nenhum dado foi alterado.'
const decimal = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 })
const triple = (point: readonly number[]) =>
  point.map((value) => decimal.format(value)).join('; ')
const tilts = { flat: 'Plana', side: 'Lateral', tilted: 'Inclinada' } as const

/** Parent-driven lifecycle: every accepted selection invalidates even a same-face request. */
export function createFaceAnalysisController(options: {
  fetcher: FaceAnalysisFetch
  changed: () => void
}) {
  let target: Target | null = null
  let account: string | null = null
  let epoch = 0
  let disposed = false
  let abort: AbortController | null = null
  let current: FaceAnalysisState = {
    status: 'idle',
    disabledReason: unavailable,
  }
  const publish = (next: FaceAnalysisState) => {
    current = next
    options.changed()
  }
  const invalidate = () => {
    epoch++
    abort?.abort()
    abort = null
  }
  const idle = (): FaceAnalysisState => ({
    status: 'idle',
    ...(target?.analysis === 'requestable'
      ? {}
      : { disabledReason: unavailable }),
  })
  return {
    // account is a local lifecycle binding, never sent to the endpoint.
    setTarget(
      next: MeshSelectionState | null,
      accountIdentity: string | null = null,
    ) {
      if (disposed) return
      invalidate()
      target = next?.status === 'ready' ? structuredClone(next) : null
      account = accountIdentity
      publish(idle())
    },
    cancel() {
      if (disposed) return
      invalidate()
      publish(idle())
    },
    state: () => current,
    async analyze() {
      if (
        disposed ||
        current.status === 'loading' ||
        !target?.selection ||
        target.analysis !== 'requestable'
      )
        return
      invalidate()
      const mine = epoch
      const saved = target
      const savedAccount = account
      const selection = saved.selection!
      const controller = new AbortController()
      abort = controller
      const isCurrent = () =>
        !disposed &&
        epoch === mine &&
        !controller.signal.aborted &&
        account === savedAccount &&
        target?.generation === saved.generation &&
        target.context.farmId === saved.context.farmId &&
        target.context.itemId === saved.context.itemId &&
        target.context.versionId === saved.context.versionId &&
        target.context.sourceSHA === saved.context.sourceSHA &&
        target.context.plate === saved.context.plate &&
        !!target.selection &&
        sameSelectedFace(target.selection, selection)
      let onAbort: () => void = () => {}
      const abandoned = new Promise<never>((_, reject) => {
        onAbort = () => reject(new Error('Analysis abandoned'))
        controller.signal.addEventListener('abort', onAbort, { once: true })
      })
      const deadline = Date.now() + 5_000
      const timeout = () => {
        if (!isCurrent()) return
        publish({
          status: 'error',
          message: 'A análise demorou demais. Nenhum dado foi alterado.',
        })
        controller.abort()
      }
      const active = () => {
        if (!isCurrent()) return false
        if (Date.now() >= deadline) {
          timeout()
          return false
        }
        return true
      }
      const timer = setTimeout(timeout, 5_000)
      publish({ status: 'loading' })
      try {
        const value = await Promise.race([
          options.fetcher(
            `/api/farms/${encodeURIComponent(saved.context.farmId)}/library/versions/${encodeURIComponent(saved.context.versionId)}/selected-face-analysis`,
            {
              sha256: selection.sourceSHA,
              plate: selection.plate,
              instanceKey: selection.instanceKey,
              triangleIndex: selection.triangleIndex,
            },
            controller.signal,
          ),
          abandoned,
        ])
        if (!active()) return
        const result: SelectedFaceAnalysisResponse =
          parseSelectedFaceAnalysisResponse(value, selection)
        if (!active()) return
        if (!result.ok) {
          publish({
            status: 'refused',
            message:
              result.code === 'stale-selection'
                ? 'A seleção mudou. Selecione a face novamente.'
                : 'A análise desta face está indisponível. Nenhum dado foi alterado.',
          })
          return
        }
        publish({
          status: 'ready',
          normal: triple(result.normal),
          tilt: tilts[result.tilt],
          centre: result.centre === null ? null : `${triple(result.centre)} mm`,
        })
      } catch {
        if (active()) publish({ status: 'error', message: failure })
      } finally {
        clearTimeout(timer)
        controller.signal.removeEventListener('abort', onAbort)
        if (epoch === mine) abort = null
        controller.abort()
      }
    },
    dispose() {
      if (disposed) return
      invalidate()
      target = null
      disposed = true
      publish({ status: 'idle', disabledReason: unavailable })
    },
  }
}
