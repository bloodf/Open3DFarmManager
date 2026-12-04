// SPDX-License-Identifier: AGPL-3.0-or-later AND MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
export type CameraDisplayState = 'loading' | 'ready' | 'error' | 'closed'

export const CAMERA_LOADING_TIMEOUT_MS = 10_000

// Rendering only. The caller owns authorization, transport and media tracks.
export function createCameraDisplaySession(input: {
  changed(state: CameraDisplayState): void
  detach(): void
}) {
  let state: CameraDisplayState = 'loading'
  let detached = false
  const detach = () => {
    if (detached) return
    detached = true
    input.detach()
  }
  const fail = () => {
    if (state === 'error' || state === 'closed') return
    clearTimeout(timer)
    state = 'error'
    detach()
    if (state === 'error') input.changed(state)
  }
  const timer = setTimeout(fail, CAMERA_LOADING_TIMEOUT_MS)
  input.changed(state)
  return {
    ready() {
      if (state !== 'loading') return
      clearTimeout(timer)
      state = 'ready'
      input.changed(state)
    },
    fail,
    close() {
      if (state === 'closed') return
      clearTimeout(timer)
      state = 'closed'
      detach()
      input.changed(state)
    },
  }
}

// A live picture requires an admitted player, just as OuiCamera requires a picture.
export function cameraPictureState(
  state: CameraDisplayState,
  hasStream: boolean,
): CameraDisplayState {
  return state === 'ready' && !hasStream ? 'closed' : state
}

export function cameraConnectionMessage(
  connection:
    | 'loading'
    | 'unavailable'
    | 'connecting'
    | 'verifying'
    | 'authenticated'
    | 'closed',
): string {
  switch (connection) {
    case 'loading':
    case 'connecting':
    case 'verifying':
      return 'Conectando à câmera…'
    case 'closed':
      return 'Conexão interrompida. A reconexão pode estar em andamento.'
    case 'unavailable':
      return 'Câmera indisponível. Visualização somente para leitura.'
    case 'authenticated':
      return 'Aguardando imagem da câmera…'
  }
}
