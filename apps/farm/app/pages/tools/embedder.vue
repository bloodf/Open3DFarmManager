<script setup lang="ts">
import { computed, reactive } from 'vue'
import { planInsertion, type Input } from '../../utils/insertion-planner/plan'

const input = reactive<Input>({
  insert: 'disc',
  shape: 'hexagon',
  face: 'top',
  length: 10,
  width: 10,
  thickness: 2,
  xyClearance: 0.2,
  zClearance: 0.2,
  faceZ: 10,
  cover: 1,
  firstLayer: 0.2,
  layerHeight: 0.2,
})
const result = computed(() => {
  try {
    return { plan: planInsertion(input), error: '' }
  } catch (error) {
    return {
      plan: null,
      error: error instanceof Error ? error.message : 'Valores inválidos.',
    }
  }
})
const fields: {
  key: keyof Pick<
    Input,
    | 'length'
    | 'width'
    | 'thickness'
    | 'xyClearance'
    | 'zClearance'
    | 'faceZ'
    | 'cover'
    | 'firstLayer'
    | 'layerHeight'
  >
  label: string
}[] = [
  { key: 'length', label: 'Comprimento ou diâmetro' },
  { key: 'width', label: 'Largura do bloco' },
  { key: 'thickness', label: 'Espessura do inserto' },
  { key: 'xyClearance', label: 'Folga lateral por lado' },
  { key: 'zClearance', label: 'Folga em altura' },
  { key: 'faceZ', label: 'Altura Z da face' },
  { key: 'cover', label: 'Cobertura mínima' },
  { key: 'firstLayer', label: 'Altura da primeira camada' },
  { key: 'layerHeight', label: 'Altura das demais camadas' },
]
function exportPlan() {
  if (!result.value.plan) return
  const blob = new Blob(
    [JSON.stringify({ input: { ...input }, plan: result.value.plan }, null, 2)],
    { type: 'application/json' },
  )
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'plano-insercao.json'
  link.click()
  URL.revokeObjectURL(url)
}
const fmt = (n: number) =>
  Number(n.toFixed(4)).toLocaleString('pt-BR', { maximumFractionDigits: 4 })
</script>

<template>
  <main class="planner" id="conteudo">
    <h1>Planejar inserção de ímã ou NFC</h1>
    <p>
      Calcule uma cavidade interna em uma face horizontal. Este plano não altera
      arquivos nem envia comandos à impressora.
    </p>
    <p>
      Confira a posição, a espessura das paredes e a contenção no modelo e no
      fatiador. Esta página não verifica a geometria da peça nem camadas
      variáveis.
    </p>
    <form @submit.prevent="exportPlan">
      <div class="fields">
        <label
          >Formato do inserto
          <select v-model="input.insert">
            <option value="disc">Disco</option>
            <option value="block">Bloco</option>
          </select></label
        >
        <label
          >Formato da cavidade
          <select v-model="input.shape">
            <option value="hexagon">Hexágono</option>
            <option value="circle">Círculo</option>
            <option value="square">Quadrado</option>
            <option value="rectangle">Retângulo</option>
          </select></label
        >
        <label
          >Face
          <select v-model="input.face">
            <option value="top">Superior</option>
            <option value="bottom">Inferior</option>
          </select></label
        >
        <label v-for="field in fields" :key="field.key"
          >{{ field.label }} (mm)<input
            v-model.number="input[field.key]"
            type="number"
            min="0"
            max="10000"
            step="any"
            required
        /></label>
      </div>
      <section aria-labelledby="preview" aria-live="polite">
        <h2 id="preview">Prévia do plano</h2>
        <p v-if="result.error" role="alert">{{ result.error }}</p>
        <template v-else-if="result.plan">
          <p>
            Cavidade: {{ fmt(result.plan.x) }} × {{ fmt(result.plan.y) }} ×
            {{ fmt(result.plan.height) }} mm. No hexágono, as medidas são entre
            faces.
          </p>
          <p>
            Fundo em Z {{ fmt(result.plan.floor) }} mm; topo em Z
            {{ fmt(result.plan.top) }} mm; pausa em Z
            {{ fmt(result.plan.pauseZ) }} mm.
          </p>
          <p>
            Cobertura calculada: {{ fmt(result.plan.cover) }} mm.
            <span v-if="result.plan.thinCover"
              >A cobertura é menor que duas camadas.</span
            >
          </p>
          <p v-if="result.plan.turned">O hexágono é girado em 30 graus.</p>
          <p v-if="result.plan.ventRadius">
            Raio dos respiros nos cantos: {{ fmt(result.plan.ventRadius) }} mm.
          </p>
        </template>
      </section>
      <button type="submit" :disabled="!result.plan">
        Exportar plano JSON
      </button>
    </form>
  </main>
</template>

<style scoped>
.planner {
  display: grid;
  gap: var(--ops-space-4);
  padding: var(--ops-space-5) var(--ops-space-4);
  max-width: 70rem;
}
form,
section,
label {
  display: grid;
  gap: var(--ops-space-2);
}
.fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
  gap: var(--ops-space-3);
}
input,
select {
  max-width: 100%;
}
button {
  justify-self: start;
}
</style>
