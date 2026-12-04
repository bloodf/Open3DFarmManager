// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

export type Shape = 'circle' | 'hexagon' | 'square' | 'rectangle'
export interface Input {
  insert: 'disc' | 'block'
  shape: Shape
  face: 'top' | 'bottom'
  length: number
  width: number
  thickness: number
  xyClearance: number
  zClearance: number
  faceZ: number
  cover: number
  firstLayer: number
  layerHeight: number
}

const EPS = 1e-6
const round = (n: number) => Math.round(n * 1e6) / 1e6

export function planInsertion(input: Input) {
  const values = [
    input.length,
    input.width,
    input.thickness,
    input.xyClearance,
    input.zClearance,
    input.faceZ,
    input.cover,
    input.firstLayer,
    input.layerHeight,
  ]
  if (values.some((v) => !Number.isFinite(v) || v < 0 || v > 10000))
    throw new Error('Informe valores finitos entre 0 e 10000 mm.')
  if (
    input.length <= 0 ||
    input.width <= 0 ||
    input.thickness <= 0 ||
    input.firstLayer <= 0 ||
    input.layerHeight <= 0
  )
    throw new Error('Dimensões e alturas de camada devem ser maiores que zero.')
  const l = input.length + 2 * input.xyClearance
  const w =
    (input.insert === 'disc' ? input.length : input.width) +
    2 * input.xyClearance
  let x = l
  let y = w
  let turned = false
  if (input.shape === 'circle')
    x = y = input.insert === 'disc' ? l : Math.hypot(l, w)
  if (input.shape === 'square') x = y = Math.max(l, w)
  if (input.shape === 'hexagon') {
    const onX = Math.max(w, (Math.sqrt(3) * l + w) / 2)
    const rotated = Math.max(l, (l + Math.sqrt(3) * w) / 2)
    turned = input.insert === 'block' && rotated < onX
    x = y = input.insert === 'disc' ? l : Math.min(onX, rotated)
  }
  const topAt = (k: number) => round(input.firstLayer + k * input.layerHeight)
  const down = (z: number) =>
    z < input.firstLayer - EPS
      ? 0
      : topAt(Math.floor((z - input.firstLayer) / input.layerHeight + EPS))
  const up = (z: number) =>
    z <= EPS
      ? 0
      : z <= input.firstLayer + EPS
        ? round(input.firstLayer)
        : topAt(Math.ceil((z - input.firstLayer) / input.layerHeight - EPS))
  const height = input.thickness + input.zClearance
  if (input.face === 'top' && input.faceZ - input.cover - height < -EPS)
    throw new Error('A cavidade alcançaria abaixo da mesa.')
  const top =
    input.face === 'top'
      ? down(input.faceZ - input.cover)
      : up(up(input.faceZ + input.cover) + height)
  const floor =
    input.face === 'top' ? down(top - height) : up(input.faceZ + input.cover)
  if (floor < -EPS) throw new Error('A cavidade alcançaria abaixo da mesa.')
  if (floor < EPS)
    throw new Error('Não haveria camada impressa sob a cavidade.')
  const pauseZ = round(top + input.layerHeight)
  if (pauseZ < input.firstLayer + input.layerHeight - EPS)
    throw new Error('A pausa ocorreria antes da segunda camada.')
  const cover = round(
    input.face === 'top' ? input.faceZ - top : floor - input.faceZ,
  )
  return {
    shape: input.shape,
    x,
    y,
    turned,
    floor,
    top,
    height: round(top - floor),
    cover,
    pauseZ,
    thinCover: cover < 2 * input.layerHeight - EPS,
    ventRadius:
      input.shape === 'square' || input.shape === 'rectangle'
        ? Math.min(0.5, 0.45 * Math.min(x, y))
        : 0,
  }
}
