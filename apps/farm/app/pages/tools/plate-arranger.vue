<script setup lang="ts">
import { ref, watch } from 'vue'
import Button from '../../components/ui/Button.vue'
import { arrangeBedWorkflow } from '../../utils/plate-arranger/bed-workflow.ts'

const text = ref('###\n#..\n#..\n\n##\n##')
const width = ref(12),
  height = ref(12),
  spacing = ref(0),
  rotate = ref(true)
const geometry = ref('rectangle')
const project = ref('projeto-1'),
  revision = ref('versao-1'),
  plate = ref(1),
  cellMm = ref(10)
const source = ref(
  JSON.stringify(
    {
      identity: { project: 'projeto-1', revision: 'versao-1', plate: 1 },
      config: {
        printable_area: ['0x0', '120x0', '120x120', '0x120'],
        bed_exclude_area: ['0x0', '20x0', '20x20', '0x20'],
        enable_prime_tower: false,
      },
      items: [
        { printable: true, partCount: 1, filaments: [1], painted: false },
        { printable: true, partCount: 1, filaments: [1], painted: false },
      ],
    },
    null,
    2,
  ),
)
const result = ref<ReturnType<typeof arrangeBedWorkflow>>()
const previewWidth = ref(12),
  previewHeight = ref(12)
const error = ref('')
watch(
  [
    text,
    width,
    height,
    spacing,
    rotate,
    geometry,
    project,
    revision,
    plate,
    cellMm,
    source,
  ],
  () => {
    result.value = undefined
    error.value = ''
  },
  { flush: 'sync' },
)
function arrange() {
  error.value = ''
  result.value = undefined
  try {
    result.value = arrangeBedWorkflow({
      text: text.value,
      geometry:
        geometry.value === 'rectangle'
          ? { kind: 'rectangle', width: width.value, height: height.value }
          : {
              kind: 'project',
              source: source.value,
              cellMm: cellMm.value,
              expected: {
                project: project.value,
                revision: revision.value,
                plate: plate.value,
              },
            },
      spacing: spacing.value,
      rotate: rotate.value,
    })
    previewWidth.value = result.value.width
    previewHeight.value = result.value.height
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
      unidades relativas na placa retangular. Na geometria do projeto, informe a
      escala em mm por célula. Não lê nem grava projetos 3MF, não altera
      arquivos nem envia comandos.
    </p>
    <form @submit.prevent="arrange">
      <label for="geometry">Geometria da placa</label>
      <select id="geometry" v-model="geometry">
        <option value="rectangle">Placa retangular em células</option>
        <option value="project">Geometria explícita do projeto</option>
      </select>
      <fieldset v-if="geometry === 'project'">
        <legend>Origem e escala da geometria</legend>
        <label
          >Projeto <input v-model="project" maxlength="120" required
        /></label>
        <label
          >Versão <input v-model="revision" maxlength="120" required
        /></label>
        <label
          >Placa
          <input
            v-model.number="plate"
            type="number"
            min="1"
            max="100"
            required
        /></label>
        <label
          >Milímetros por célula
          <input
            v-model.number="cellMm"
            type="number"
            min="0.001"
            max="1000"
            step="any"
            required
        /></label>
        <label for="project-geometry">Dados da geometria em JSON</label>
        <textarea
          id="project-geometry"
          v-model="source"
          rows="14"
          maxlength="20000"
          spellcheck="false"
          aria-describedby="geometry-help"
        />
        <p id="geometry-help">
          Informe identity (project, revision e plate), config do projeto e
          items (printable, partCount, filaments e painted). printable_area e
          bed_exclude_area usam pontos “XxY” em mm. A torre de purga usa a
          configuração e os materiais informados; Informe um item por peça, na
          ordem das formas. A torre é uma estimativa, não a geometria final
          fatiada. Confira a origem: estes dados são fornecidos manualmente, sem
          leitura do arquivo.
        </p>
        <p>
          Células parcialmente fora da placa ou sobre exclusões e torre ficam
          indisponíveis. A escala pode descartar espaços estreitos. Alterar
          qualquer dado limpa o resultado anterior.
        </p>
      </fieldset>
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
      <div v-if="geometry === 'rectangle'" class="dimensions">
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
      </div>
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
      <label><input v-model="rotate" type="checkbox" /> Permitir rotação</label>
      <Button type="submit">Organizar peças</Button>
    </form>
    <p v-if="error" role="alert">{{ error }}</p>
    <section v-if="result" aria-label="Resultado da organização">
      <p v-if="result.identity">
        Projeto {{ result.identity.project }}, versão
        {{ result.identity.revision }}, placa {{ result.identity.plate }}.
        Escala: {{ result.cellMm }} mm por célula. Origem:
        {{ result.origin.join(', ') }} mm.
      </p>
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
        <defs>
          <pattern
            id="arranger-reserved"
            width="0.4"
            height="0.4"
            patternUnits="userSpaceOnUse"
          >
            <path
              d="M0,0 L0.4,0.4 M-0.1,0.3 L0.1,0.5 M0.3,-0.1 L0.5,0.1"
              stroke="var(--text)"
              stroke-width="0.08"
            />
          </pattern>
        </defs>
        <rect width="100%" height="100%" class="bed" />
        <g :transform="`translate(0 ${previewHeight}) scale(1 -1)`">
          <rect
            v-for="cell in result.allowed"
            :key="`allowed-${cell.x},${cell.y}`"
            :x="cell.x"
            :y="cell.y"
            width="1"
            height="1"
            fill="var(--surface)"
            stroke="var(--accent)"
            stroke-width="0.02"
          />
          <rect
            v-for="cell in result.blocked"
            :key="`blocked-${cell.x},${cell.y}`"
            :x="cell.x"
            :y="cell.y"
            width="1"
            height="1"
            fill="url(#arranger-reserved)"
          />
        </g>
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
      <p v-if="result.allowed">
        Áreas com contorno: células contidas na placa. Áreas hachuradas:
        exclusões e torre de purga.
      </p>
      <ul v-if="result.failed.length" aria-label="Peças sem posição">
        <li v-for="index in result.failed" :key="index">
          Peça {{ index + 1 }} sem posição: não coube na busca limitada com esta
          geometria, espaçamento e rotação.
        </li>
      </ul>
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
input,
select {
  color: var(--text);
  background: var(--surface-raised);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: var(--space-2);
}
fieldset {
  display: grid;
  min-width: 0;
  gap: var(--space-3);
  border: 1px solid var(--color-border);
}
fieldset label {
  display: grid;
  gap: var(--space-2);
}
input,
select,
textarea {
  min-width: 0;
  max-width: 100%;
}
p,
li {
  overflow-wrap: anywhere;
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
