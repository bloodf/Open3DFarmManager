import { describe, expect, it } from 'vitest'
import {
  cameraUnavailableReason,
  selectedCameraIndex,
} from '../../../apps/farm/app/utils/orca-webcam-selection/index.ts'

describe('webcam selection', () => {
  it('selects the first available row if the list shrinks', () => {
    expect(selectedCameraIndex(0, 1)).toBe(0)
    expect(selectedCameraIndex(2, 3)).toBe(2)
    expect(selectedCameraIndex(2, 2)).toBe(0)
    expect(selectedCameraIndex(-1, 2)).toBe(0)
    expect(selectedCameraIndex(0, 0)).toBe(0)
  })

  it('explains disabled cameras and missing streams', () => {
    expect(cameraUnavailableReason({ enabled: false })).toBe(
      'Esta câmera está desativada.',
    )
    expect(cameraUnavailableReason({ enabled: true })).toBe(
      'Imagem indisponível para esta câmera.',
    )
    expect(cameraUnavailableReason(undefined)).toBe(
      'Imagem indisponível para esta câmera.',
    )
  })
})
