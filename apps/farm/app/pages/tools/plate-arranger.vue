<script setup lang="ts">
import { ref } from 'vue'
import Button from '../../components/ui/Button.vue'
import { arrangePlate } from '../../utils/plate-arranger/index.ts'

const text = ref('###\n#..\n#..\n\n##\n##')
const width = ref(12),
  height = ref(12),
  spacing = ref(0),
  rotate = ref(true)
const result = ref<ReturnType<typeof arrangePlate>>()
const previewWidth = ref(12),
  previewHeight = ref(12)
const error = ref('')
function arrange() {
  error.value = ''
  result.value = undefined
  try {
    result.value = arrangePlate({
      text: text.value,
      width: width.value,
      height: height.value,
      spacing: spacing.value,
      rotate: rotate.value,
    })
    previewWidth.value = width.value
    previewHeight.value = height.value
  } catch (cause) {
    error.value =
      cause instanceof Error
        ? cause.message
        : 'Não foi possível organizar as peças.'
  }
}
</script>

<template>
  <main class="arranger">
    <h1>Organizar peças na placa</h1>
    <p>
      Simulação local de formas em grade. Cada # ocupa uma célula; cada ponto
      deixa espaço livre. Separe peças com uma linha em branco.
    </p>
    <p>
      Até 12 peças de 16 × 16 células e placa de 48 × 48. As células são
      unidades relativas, sem escala física. Não altera arquivos nem envia
      comandos.
    </p>
    <form @submit.prevent="arrange">
      <label for="shapes">Formas das peças</label>
      <textarea
        id="shapes"
        v-model="text"
        rows="10"
        maxlength="4000"
        spellcheck="false"
        aria-describedby="shape-help"
      />
      <p id="shape-help">
        Use apenas # e ponto, com linhas de igual largura em cada peça. Rotações
        disponíveis: 0°, 90°, 180° e 270°.
      </p>
      <div class="dimensions">
        <label
          >Largura da placa em células
          <input v-model.number="width" type="number" min="1" max="48" required
        /></label>
        <label
          >Altura da placa em células
          <input
            v-model.number="height"
            type="number"
            min="1"
            max="48"
            required
        /></label>
        <label
          >Espaçamento em células
          <input
            v-model.number="spacing"
            type="number"
            min="0"
            max="4"
            step="0.25"
            required
        /></label>
      </div>
      <label><input v-model="rotate" type="checkbox" /> Permitir rotação</label>
      <Button type="submit">Organizar peças</Button>
    </form>
    <p v-if="error" role="alert">{{ error }}</p>
    <section v-if="result" aria-label="Resultado da organização">
      <p role="status">
        {{ result.placed.length }} peças posicionadas.
        {{ result.failed.length }} peças sem posição.
      </p>
      <p v-if="result.failed.length">
        Sem posição: {{ result.failed.map((index) => index + 1).join(', ') }}. A
        busca tem limites e não garante a melhor organização.
      </p>
      <svg
        :viewBox="`0 0 ${previewWidth} ${previewHeight}`"
        role="img"
        aria-label="Prévia das células ocupadas na placa"
      >
        <rect width="100%" height="100%" class="bed" />
        <g
          v-for="part in result.placed"
          :key="part.index"
          :transform="`translate(0 ${previewHeight}) scale(1 -1)`"
        >
          <title>
            Peça {{ part.index + 1 }}, rotação {{ part.angle }} graus
          </title>
          <rect
            v-for="cell in part.cells"
            :key="`${cell.x},${cell.y}`"
            :x="cell.x"
            :y="cell.y"
            width="1"
            height="1"
            class="cell"
            :opacity="0.45 + (part.index % 4) * 0.15"
          />
        </g>
      </svg>
      <ul>
        <li v-for="part in result.placed" :key="part.index">
          Peça {{ part.index + 1 }}: {{ part.angle }}°,
          {{ part.cells.length }} células.
        </li>
      </ul>
    </section>
    <p v-else-if="!error">
      Preencha as formas e selecione Organizar peças para ver a prévia.
    </p>
  </main>
</template>

<style scoped>
.arranger {
  max-width: 60rem;
  margin: auto;
  padding: var(--space-4);
  color: var(--text);
}
form {
  display: grid;
  gap: var(--space-3);
}
textarea {
  width: 100%;
  box-sizing: border-box;
  font-family: monospace;
}
textarea,
input {
  color: var(--text);
  background: var(--surface-raised);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: var(--space-2);
}
.dimensions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
}
.dimensions label {
  display: grid;
  gap: var(--space-2);
  flex: 1 1 12rem;
}
svg {
  display: block;
  width: 100%;
  max-height: 32rem;
  margin-top: var(--space-3);
}
.bed {
  fill: var(--surface-raised);
  stroke: var(--text);
  stroke-width: 0.1;
}
.cell {
  fill: var(--accent);
  stroke: var(--text);
  stroke-width: 0.05;
}
</style>
