// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723

/** Keep a selected row available when the camera list shrinks. */
export function selectedCameraIndex(index: number, count: number): number {
  return index >= 0 && index < count ? index : 0
}

export function cameraUnavailableReason(
  camera: { enabled: boolean } | undefined,
): string {
  return camera && !camera.enabled
    ? 'Esta câmera está desativada.'
    : 'Imagem indisponível para esta câmera.'
}
