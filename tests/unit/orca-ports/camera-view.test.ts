import { expect, test } from 'vitest'
import {
  cameraConnectionMessage,
  cameraPictureState,
} from '../../../apps/farm/app/utils/camera-display.ts'

test('a live state without a player falls back to unavailable', () => {
  expect(cameraPictureState('ready', false)).toBe('closed')
  expect(cameraPictureState('ready', true)).toBe('ready')
  expect(cameraPictureState('loading', false)).toBe('loading')
  expect(cameraPictureState('error', false)).toBe('error')
  expect(cameraPictureState('closed', true)).toBe('closed')
})

test('connection messages distinguish recovery and read-only unavailability', () => {
  expect(cameraConnectionMessage('closed')).toBe(
    'Conexão interrompida. A reconexão pode estar em andamento.',
  )
  expect(cameraConnectionMessage('connecting')).toBe('Conectando à câmera…')
  expect(cameraConnectionMessage('verifying')).toBe('Conectando à câmera…')
  expect(cameraConnectionMessage('authenticated')).toBe(
    'Aguardando imagem da câmera…',
  )
  expect(cameraConnectionMessage('unavailable')).toBe(
    'Câmera indisponível. Visualização somente para leitura.',
  )
})
