<!-- SPDX-License-Identifier: GPL-3.0-only -->
<!-- Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee -->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { listenForAuthInvalidation } from '../../utils/auth-invalidation'
import { createEmbedderWorkflow } from '../../utils/insertion-planner/workflow'
import { formatNumber } from '../../utils/ui-format'

const workflow = createEmbedderWorkflow()
const input = reactive({
  source: '',
  objectId: '',
  insert: 'disc',
  kind: 'magnet',
  shape: 'hexagon',
  mode: 'embedded',
  length: 10,
  width: 10,
  thickness: 2,
  xyClearance: 0.2,
  zClearance: 0.2,
  cover: 1,
  x: 0,
  y: 0,
  faceZ: 10,
  nx: 0,
  ny: 0,
  nz: 1,
  spin: 0,
  firstLayer: 0.2,
  layerHeight: 0.2,
  gridKnown: true,
  profile: false,
  objectIndex: 0,
  ranges: '',
  instancesRigid: true,
  polarity: '',
})
const result = ref(workflow.result)
const notice = ref('')
const presetId = ref('magnet-disc-10x2')
const presetName = ref('')
const userPresets = ref(workflow.presets)
let disposeAuth = () => {}
onMounted(() => {
  disposeAuth = listenForAuthInvalidation(() => {
    workflow.updateIdentity(crypto.randomUUID())
    result.value = workflow.result
    userPresets.value = workflow.presets
    notice.value = 'A sessão mudou. Calcule novamente.'
  })
})
onUnmounted(() => disposeAuth())
const payload = computed(() => ({
  source: input.source,
  objectId: input.objectId,
  insert: input.insert,
  kind: input.kind,
  shape: input.shape,
  mode: input.mode,
  length: input.length,
  width: input.width,
  thickness: input.thickness,
  xyClearance: input.xyClearance,
  zClearance: input.zClearance,
  cover: input.cover,
  point: [input.x, input.y, input.faceZ],
  normal: [input.nx, input.ny, input.nz],
  spin: input.spin,
  grid: input.gridKnown
    ? { first: input.firstLayer, height: input.layerHeight }
    : null,
  layers: {
    profile: input.profile,
    objectIndex: input.objectIndex,
    ranges: input.ranges.trim()
      ? input.ranges.split(',').map((v) => (v.trim() ? Number(v) : NaN))
      : [],
  },
  instancesRigid: input.instancesRigid,
  polarity: input.polarity || null,
}))
watch(
  input,
  () => {
    workflow.clear()
    result.value = workflow.result
    notice.value = ''
  },
  { flush: 'sync' },
)
watch(
  () => `${input.source}\n${input.objectId}`,
  (next) => {
    workflow.updateIdentity(next)
    userPresets.value = workflow.presets
  },
  { flush: 'sync' },
)
const fields: {
  key: keyof Pick<
    typeof input,
    | 'length'
    | 'width'
    | 'thickness'
    | 'xyClearance'
    | 'zClearance'
    | 'cover'
    | 'x'
    | 'y'
    | 'faceZ'
    | 'nx'
    | 'ny'
    | 'nz'
    | 'spin'
    | 'firstLayer'
    | 'layerHeight'
    | 'objectIndex'
  >
  label: string
  min: number
  max: number
}[] = [
  {
    key: 'length',
    label: 'Comprimento ou diâmetro (mm)',
    min: 0.001,
    max: 300,
  },
  { key: 'width', label: 'Largura do bloco (mm)', min: 0.001, max: 300 },
  {
    key: 'thickness',
    label: 'Espessura do inserto (mm)',
    min: 0.001,
    max: 300,
  },
  {
    key: 'xyClearance',
    label: 'Folga lateral por lado (mm)',
    min: 0,
    max: 10000,
  },
  { key: 'zClearance', label: 'Folga em altura (mm)', min: 0, max: 10000 },
  { key: 'cover', label: 'Cobertura mínima (mm)', min: 0, max: 10000 },
  { key: 'x', label: 'Ponto X (mm)', min: -10000, max: 10000 },
  { key: 'y', label: 'Ponto Y (mm)', min: -10000, max: 10000 },
  { key: 'faceZ', label: 'Ponto Z da face (mm)', min: -10000, max: 10000 },
  { key: 'nx', label: 'Normal X', min: -10000, max: 10000 },
  { key: 'ny', label: 'Normal Y', min: -10000, max: 10000 },
  { key: 'nz', label: 'Normal Z', min: -10000, max: 10000 },
  { key: 'spin', label: 'Rotação (graus)', min: -360, max: 360 },
  {
    key: 'firstLayer',
    label: 'Altura da primeira camada (mm)',
    min: 0.001,
    max: 10000,
  },
  {
    key: 'layerHeight',
    label: 'Altura das demais camadas (mm)',
    min: 0.001,
    max: 10000,
  },
  { key: 'objectIndex', label: 'Índice do objeto', min: 0, max: 10000 },
]
function selectHorizontalFace(event: Event) {
  if (!(event.target instanceof HTMLSelectElement)) return
  input.nx = 0
  input.ny = 0
  input.nz = event.target.value === 'bottom' ? -1 : 1
}
function calculate() {
  result.value = workflow.run(payload.value)
}
function applyPreset() {
  try {
    Object.assign(input, workflow.selectPreset(presetId.value))
    notice.value = 'Predefinição aplicada. Calcule novamente.'
  } catch {
    notice.value = 'Predefinição não encontrada ou inválida.'
  }
  result.value = workflow.result
}
function savePreset() {
  try {
    userPresets.value = workflow.savePreset({
      ...(userPresets.value.some((preset) => preset.id === presetId.value)
        ? { id: presetId.value }
        : {}),
      name: presetName.value,
      kind: input.kind,
      shape: input.insert,
      d: input.length,
      l: input.length,
      w: input.width,
      t: input.thickness,
    })
    notice.value = 'Predefinição guardada somente nesta página.'
  } catch {
    notice.value =
      'Use um nome de 1 a 40 caracteres e dimensões maiores que zero até 300 mm.'
  }
  result.value = workflow.result
}
function removePreset() {
  try {
    workflow.removePreset(presetId.value)
    userPresets.value = workflow.presets
    notice.value = 'Predefinição removida.'
  } catch {
    notice.value = 'Selecione uma predefinição local para remover.'
  }
  result.value = workflow.result
}
function exportPlan() {
  const json = workflow.exportPlan(payload.value)
  result.value = workflow.result
  if (!json) return
  const url = URL.createObjectURL(
    new Blob([json], { type: 'application/json' }),
  )
  const link = document.createElement('a')
  link.href = url
  link.download = 'plano-insercao.json'
  link.click()
  URL.revokeObjectURL(url)
  notice.value = 'Plano JSON exportado.'
}
const fmt = (n: number) => formatNumber(n, { maximumFractionDigits: 4 })
// pocket.py vent_radius: this formula has no exported geometry port.
const ventRadius = computed(() =>
  result.value.kind === 'ready' &&
  ['square', 'rectangle'].includes(result.value.pocket.shape)
    ? Math.min(0.5, 0.45 * Math.min(...result.value.pocket.size.slice(0, 2)))
    : 0,
)
const faces: Record<string, string> = {
  top: 'Superior',
  bottom: 'Inferior',
  side: 'Lateral',
  tilted: 'Inclinada',
}
const shapes: Record<string, string> = {
  circle: 'Círculo',
  hexagon: 'Hexágono',
  square: 'Quadrado',
  rectangle: 'Retângulo',
  slot: 'Ranhura',
}
</script>

<template>
  <main class="planner" id="conteudo">
    <h1>Planejar inserção de ímã ou NFC</h1>
    <p>
      Informe a posição e a normal da face na placa. O plano não altera malhas,
      não grava arquivos do projeto e não envia comandos à impressora.
    </p>
    <p>
      Confira paredes e contenção no modelo e no fatiador. As camadas variáveis
      são declaradas por você; a geometria não é inspecionada.
    </p>
    <form @submit.prevent="calculate">
      <div class="fields">
        <label
          >Origem ou versão do modelo<input
            v-model="input.source"
            maxlength="160"
            required
        /></label>
        <label
          >Identificador do objeto<input
            v-model="input.objectId"
            maxlength="160"
            required
        /></label>
        <label
          >Tipo do inserto<select v-model="input.kind">
            <option value="magnet">Ímã</option>
            <option value="nfc">NFC</option>
            <option value="nut">Porca</option>
          </select></label
        >
        <label
          >Formato do inserto<select v-model="input.insert">
            <option value="disc">Disco</option>
            <option value="block">Bloco</option>
          </select></label
        >
        <label
          >Formato da cavidade<select v-model="input.shape">
            <option value="hexagon">Hexágono</option>
            <option value="circle">Círculo</option>
            <option value="square">Quadrado</option>
            <option value="rectangle">Retângulo</option>
          </select></label
        >
        <label
          >Modo<select v-model="input.mode">
            <option value="embedded">Inserção interna com pausa</option>
            <option value="open">Cavidade aberta sem pausa</option>
          </select></label
        >
        <label
          >Face horizontal<select
            :value="
              input.nz === -1 && input.nx === 0 && input.ny === 0
                ? 'bottom'
                : input.nz === 1 && input.nx === 0 && input.ny === 0
                  ? 'top'
                  : 'custom'
            "
            @change="selectHorizontalFace"
          >
            <option value="top">Superior</option>
            <option value="bottom">Inferior</option>
            <option value="custom" disabled>Normal personalizada</option>
          </select></label
        >
        <label v-for="field in fields" :key="field.key"
          >{{ field.label
          }}<input
            v-model.number="input[field.key]"
            type="number"
            :min="field.min"
            :max="field.max"
            step="any"
            required
        /></label>
        <label
          >Polaridade<select v-model="input.polarity">
            <option value="">Não informada</option>
            <option value="N">Norte</option>
            <option value="S">Sul</option>
          </select></label
        >
        <label
          ><input v-model="input.gridKnown" type="checkbox" />Alturas de camada
          conhecidas</label
        >
        <label
          ><input v-model="input.profile" type="checkbox" />Perfil global com
          camadas variáveis</label
        >
        <label
          >Índices com faixas de altura variável, separados por vírgula<input
            v-model="input.ranges"
            maxlength="6000"
            placeholder="0, 2"
        /></label>
        <label
          ><input v-model="input.instancesRigid" type="checkbox" />Cópias
          diferem somente por rotação em Z</label
        >
      </div>
      <button type="submit">Calcular plano</button>
    </form>
    <section aria-labelledby="presets">
      <h2 id="presets">Predefinições</h2>
      <label
        >Identificador da predefinição<input
          v-model="presetId"
          list="preset-list"
          maxlength="40"
      /></label>
      <datalist id="preset-list">
        <option value="magnet-disc-10x2">Ímã disco 10 × 2 mm</option>
        <option value="nfc-card">Cartão NFC</option>
        <option value="nut-hex-m3">Porca hexagonal M3</option>
        <option
          v-for="preset in userPresets"
          :key="String(preset.id)"
          :value="String(preset.id)"
        >
          {{ preset.name }}
        </option>
      </datalist>
      <div class="actions">
        <button type="button" @click="applyPreset">Aplicar predefinição</button
        ><button type="button" @click="removePreset">
          Remover predefinição local
        </button>
      </div>
      <form @submit.prevent="savePreset">
        <label
          >Nome da predefinição local<input
            v-model="presetName"
            maxlength="40"
            required /></label
        ><button type="submit">Guardar dimensões nesta página</button>
      </form>
      <p>
        Predefinições locais são descartadas ao trocar a origem ou o objeto e ao
        sair desta página.
      </p>
    </section>
    <section aria-labelledby="preview" aria-live="polite">
      <h2 id="preview">Prévia do plano</h2>
      <p v-if="result.kind === 'empty'">
        Preencha os dados e calcule o plano. Alterações descartam o resultado
        anterior.
      </p>
      <p v-else-if="result.kind === 'blocked'" role="alert">
        {{ result.detail }} Código: {{ result.code }}.
      </p>
      <template v-else>
        <p>
          {{ faces[result.pocket.face] }}; {{ shapes[result.pocket.shape] }}.
          Cavidade: {{ result.pocket.size.map(fmt).join(' × ') }} mm. No
          hexágono, as medidas são entre faces.
        </p>
        <p v-if="result.pocket.floor !== null && result.pocket.top !== null">
          Fundo em Z {{ fmt(result.pocket.floor) }} mm; topo em Z
          {{ fmt(result.pocket.top) }} mm.
        </p>
        <p v-if="result.pocket.pauseZ !== null">
          Pausa em Z {{ fmt(result.pocket.pauseZ) }} mm. Confira no fatiador
          antes de imprimir.
        </p>
        <p v-else>Cavidade aberta, sem pausa.</p>
        <p v-if="result.pocket.cover !== null">
          Cobertura calculada: {{ fmt(result.pocket.cover) }} mm.
        </p>
        <p v-if="result.pocket.warnings.includes('thin_cover')">
          A cobertura é menor que o limite recomendado para esta face.
        </p>
        <p v-if="result.pocket.turned">O hexágono é girado em 30 graus.</p>
        <p v-if="ventRadius">
          Raio dos respiros nos cantos: {{ fmt(ventRadius) }} mm.
        </p>
      </template>
      <button
        type="button"
        :disabled="result.kind !== 'ready'"
        @click="exportPlan"
      >
        Exportar plano JSON
      </button>
    </section>
    <p role="status">{{ notice }}</p>
  </main>
</template>

<style scoped>
.planner {
  display: grid;
  gap: var(--ops-space-4);
  padding: var(--ops-space-5) var(--ops-space-4);
  max-width: 70rem;
  overflow-wrap: anywhere;
}
form,
section,
label {
  display: grid;
  gap: var(--ops-space-2);
  min-width: 0;
}
.fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
  gap: var(--ops-space-3);
}
input,
select {
  max-width: 100%;
  min-width: 0;
}
button {
  justify-self: start;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ops-space-2);
}
</style>
