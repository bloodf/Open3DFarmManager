// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
// Workflow adapts session.py; geometry and presets retain their third_party/orca-ports notices.
import { z } from 'zod'
import {
  Blocked,
  plan,
  type Pocket,
} from '../../../../../packages/shared/src/orca-embedder/embedder-plan'
import { variableLayers } from '../../../../../packages/shared/src/orca-embedder/embedder-variable-layers'
import {
  find,
  upsert,
  deletePreset,
  type PresetData,
} from '../../../../../packages/shared/src/orca-embedder/embedder-presets-edit'

const dimension = z.number().finite().min(0.001).max(300)
const distance = z.number().finite().min(0).max(10000)
const coordinate = z.number().finite().min(-10000).max(10000)
const vector = z.tuple([coordinate, coordinate, coordinate])
export const workflowInput = z.object({
  source: z.string().trim().min(1).max(160),
  objectId: z.string().trim().min(1).max(160),
  insert: z.enum(['disc', 'block']),
  kind: z.enum(['magnet', 'nfc', 'nut']),
  shape: z.enum(['circle', 'hexagon', 'square', 'rectangle']),
  mode: z.enum(['embedded', 'open']),
  length: dimension,
  width: dimension,
  thickness: dimension,
  xyClearance: distance,
  zClearance: distance,
  cover: distance,
  point: vector,
  normal: vector.refine((v) => Math.hypot(...v) > 1e-12),
  spin: z.number().finite().min(-360).max(360),
  grid: z
    .object({ first: distance.min(0.001), height: distance.min(0.001) })
    .nullable(),
  layers: z.object({
    profile: z.boolean(),
    objectIndex: z.number().int().min(0).max(10000),
    ranges: z.array(z.number().int().min(0).max(10000)).max(1000),
  }),
  instancesRigid: z.boolean(),
  polarity: z.enum(['N', 'S']).nullable(),
})
export type WorkflowInput = z.infer<typeof workflowInput>
export type WorkflowResult =
  | { kind: 'empty' }
  | { kind: 'blocked'; code: string; detail: string }
  | { kind: 'ready'; pocket: Pocket; input: WorkflowInput }

export const refusalText: Readonly<Record<string, string>> = {
  bad_request:
    'Preencha a origem, o objeto e todos os valores dentro dos limites indicados.',
  variable_layer_height:
    'A inserção interna exige camadas de altura constante. Use cavidade aberta ou revise as camadas.',
  no_layer_height:
    'Informe as alturas de camada para planejar uma inserção interna.',
  tilted_face: 'A inserção interna não aceita uma face inclinada.',
  instances_differ: 'As cópias do objeto diferem além de uma rotação em Z.',
  below_bed: 'A cavidade alcançaria abaixo da mesa.',
  no_floor: 'Não haveria camada impressa sob a cavidade.',
  pause_too_low: 'A pausa ocorreria antes da segunda camada.',
}

/** A local planning session. Never reads meshes, persists presets or dispatches commands. */
export function createEmbedderWorkflow() {
  let result: WorkflowResult = { kind: 'empty' }
  let identity = ''
  let presets: PresetData[] = []
  const clear = () => {
    result = { kind: 'empty' }
  }
  function updateIdentity(next: string) {
    if (next !== identity) {
      identity = next
      presets = []
      clear()
    }
  }
  function run(raw: unknown): WorkflowResult {
    clear()
    const parsed = workflowInput.safeParse(raw)
    if (!parsed.success)
      return (result = {
        kind: 'blocked',
        code: 'bad_request',
        detail: refusalText.bad_request ?? '',
      })
    const input = parsed.data
    if (input.polarity !== null && input.kind !== 'magnet')
      return (result = {
        kind: 'blocked',
        code: 'bad_request',
        detail: refusalText.bad_request ?? '',
      })
    try {
      if (input.mode === 'embedded' && input.grid === null)
        throw new Blocked('no_layer_height')
      const variable = variableLayers(
        {
          profile: input.layers.profile,
          objects: new Map([
            [input.objectId, { index: input.layers.objectIndex }],
          ]),
          ranges: new Set(input.layers.ranges),
        },
        input.objectId,
      )
      const pocket = plan(
        {
          insert: {
            shape: input.insert,
            l: input.length,
            w: input.insert === 'disc' ? input.length : input.width,
            t: input.thickness,
          },
          mode: input.mode,
          shape: input.shape,
          point: input.point,
          normal: input.normal,
          spin: input.spin,
          cover: input.cover,
          polarity: input.polarity,
        },
        {
          grid: input.grid ?? { first: 1, height: 1 },
          xyClearance: input.xyClearance,
          zClearance: input.zClearance,
          instancesRigid: input.instancesRigid,
          block: variable ? 'variable_layer_height' : null,
        },
      )
      return (result = { kind: 'ready', pocket, input })
    } catch (error) {
      const code = error instanceof Blocked ? error.code : 'bad_request'
      return (result = {
        kind: 'blocked',
        code,
        detail: refusalText[code] ?? 'Não foi possível calcular este plano.',
      })
    }
  }
  function exportPlan(raw: unknown): string | null {
    const parsed = workflowInput.safeParse(raw)
    if (
      result.kind !== 'ready' ||
      !parsed.success ||
      JSON.stringify(parsed.data) !== JSON.stringify(result.input)
    ) {
      clear()
      return null
    }
    return JSON.stringify(
      {
        source: 'bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee',
        input: result.input,
        pocket: result.pocket,
      },
      null,
      2,
    )
  }
  function savePreset(raw: unknown) {
    clear()
    presets = upsert(presets, raw)
    return presets.map((p) => ({ ...p }))
  }
  function removePreset(id: string) {
    clear()
    presets = deletePreset(presets, id)
  }
  function selectPreset(id: string) {
    clear()
    const built = find(id)
    const data = built?.as_dict() ?? presets.find((p) => p.id === id)
    if (!data) throw new Error('Predefinição não encontrada.')
    const parsed = z
      .object({
        shape: z.enum(['disc', 'block']),
        kind: z.enum(['magnet', 'nfc', 'nut']),
        d: dimension.optional(),
        l: dimension.optional(),
        w: dimension.optional(),
        t: dimension,
      })
      .parse(data)
    const length = parsed.shape === 'disc' ? parsed.d : parsed.l
    const width = parsed.shape === 'disc' ? parsed.d : parsed.w
    if (length === undefined || width === undefined)
      throw new Error('Dimensões não informadas.')
    return {
      insert: parsed.shape,
      kind: parsed.kind,
      length,
      width,
      thickness: parsed.t,
    }
  }
  return {
    run,
    clear,
    updateIdentity,
    exportPlan,
    savePreset,
    removePreset,
    selectPreset,
    get result() {
      return result
    },
    get presets() {
      return presets.map((p) => ({ ...p }))
    },
  }
}
