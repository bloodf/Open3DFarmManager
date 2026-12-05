<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, useId, watch } from 'vue'
import Button from '../ui/Button.vue'
import DataTable from '../ui/DataTable.vue'
import Field from '../ui/Field.vue'
import {
  MAX_ARRANGEMENT_SPACING_MM,
  createOrganizerPreviewController,
  describeView,
  parsePreviewChoices,
  plateOptions,
  projectBed,
  type PreviewContext,
  type PreviewFetch,
  type PreviewState,
} from '../../utils/library-organizer-preview.ts'

const props = defineProps<{
  /** The selected farm and version; null closes every request. */
  context: PreviewContext | null
  /** Version label for headings, e.g. "Peça (v3)". */
  label: string
  /** Injected only by harnesses; the page uses the app fetch. */
  fetcher?: PreviewFetch
}>()

const plate = ref('1')
const spacingMm = ref('0')
const quarterTurns = ref(false)
const state = shallowRef<PreviewState>({ status: 'idle' })
const titleId = useId()
const figureId = useId()

const controller = createOrganizerPreviewController({
  fetch: props.fetcher ?? ((url, options) => $fetch(url, options)),
  onChange: (next) => {
    state.value = next
  },
})
state.value = controller.state()

const plates = computed(() =>
  props.context ? plateOptions(props.context.version) : [],
)
// A new version or farm starts from the first plate of that version.
watch(
  () => [props.context?.farmId, props.context?.version.id] as const,
  () => {
    plate.value = '1'
  },
  { flush: 'sync' },
)
watch(
  () =>
    [props.context, plate.value, spacingMm.value, quarterTurns.value] as const,
  ([context, p, s, q]) =>
    controller.setInput(context, {
      plate: p,
      spacingMm: s,
      quarterTurns: q,
    }),
  { immediate: true, deep: true, flush: 'sync' },
)
onBeforeUnmount(() => controller.dispose())

const spacingError = computed(() => {
  if (!props.context) return undefined
  const parsed = parsePreviewChoices(props.context.version, {
    plate: plate.value,
    spacingMm: spacingMm.value,
    quarterTurns: quarterTurns.value,
  })
  return !parsed.ok && parsed.field === 'spacingMm' ? parsed.message : undefined
})
const busy = computed(() => state.value.status === 'busy')
const ready = computed(() =>
  state.value.status === 'ready' ? state.value.view : null,
)
const projection = computed(() =>
  ready.value ? projectBed(ready.value.bed) : null,
)
const text = computed(() => (ready.value ? describeView(ready.value) : null))
const columns = [
  { id: 'name', label: 'Objeto' },
  { id: 'before', label: 'Posição atual' },
  { id: 'after', label: 'Posição proposta' },
  { id: 'turns', label: 'Giro' },
]
</script>

<template>
  <section class="organizer" :aria-labelledby="titleId" :aria-busy="busy">
    <h3 :id="titleId">Prévia simplificada da organização — {{ label }}</h3>
    <p class="note">
      Mostra só os retângulos que cada objeto ocupa na placa. Não confere a
      malha, colisões nem se a impressão vai dar certo, e nada é salvo no
      arquivo.
    </p>

    <p v-if="state.status === 'unsupported'" role="status" class="note">
      {{ state.message }}
    </p>
    <form
      v-else
      class="choices"
      novalidate
      @submit.prevent="controller.generate()"
    >
      <Field label="Placa">
        <template #default="{ control }">
          <select v-bind="control" v-model="plate" :disabled="busy">
            <option v-for="n in plates" :key="n" :value="String(n)">
              Placa {{ n }} de {{ plates.length }}
            </option>
          </select>
        </template>
      </Field>
      <Field
        label="Espaçamento entre objetos (mm)"
        :hint="`De 0 a ${MAX_ARRANGEMENT_SPACING_MM} mm. O arquivo pode exigir um espaçamento maior.`"
        :error="spacingError"
      >
        <template #default="{ control }">
          <input
            v-bind="control"
            v-model="spacingMm"
            type="text"
            inputmode="decimal"
            :disabled="busy"
          />
        </template>
      </Field>
      <label class="check">
        <input v-model="quarterTurns" type="checkbox" :disabled="busy" />
        Permitir girar objetos em 90°
      </label>
      <div class="actions">
        <Button type="submit" class="ops-primary" :disabled="busy">
          {{ busy ? 'Gerando prévia…' : 'Gerar prévia' }}
        </Button>
      </div>
    </form>

    <p v-if="busy" role="status">Gerando prévia…</p>
    <p v-else-if="state.status === 'error'" role="alert" class="error">
      {{ state.message }}
    </p>
    <p v-else-if="state.status === 'idle'" role="status" class="note">
      Escolha as opções e gere a prévia.
    </p>

    <template v-if="ready && projection && text">
      <p role="status">{{ text.summary }}</p>
      <p v-if="!ready.items.length" class="note">Nenhum objeto nesta placa.</p>
      <figure v-else class="bed" :aria-labelledby="figureId">
        <svg
          role="img"
          :aria-labelledby="figureId"
          :viewBox="`0 0 ${projection.width} ${projection.height}`"
          preserveAspectRatio="xMidYMid meet"
        >
          <rect
            class="plate"
            x="0"
            y="0"
            :width="projection.width"
            :height="projection.height"
          />
          <rect
            v-for="item in ready.items"
            :key="`${item.id}-before`"
            class="before"
            v-bind="projection.rect(item.before)"
          />
          <rect
            v-for="item in ready.items"
            :key="`${item.id}-after`"
            class="after"
            v-bind="projection.rect(item.after)"
          />
        </svg>
        <figcaption :id="figureId">
          Vista de cima da placa {{ ready.plate }}. Contorno tracejado: posição
          atual. Preenchido: posição proposta. Detalhes na tabela abaixo.
        </figcaption>
      </figure>
      <DataTable
        v-if="ready.items.length"
        caption="Posições na prévia simplificada"
        :columns="columns"
        :rows="text.rows"
      />
    </template>
  </section>
</template>

<style scoped>
.organizer {
  display: grid;
  gap: var(--ops-space-3);
}
.organizer h3 {
  margin: 0;
  overflow-wrap: anywhere;
}
.note {
  margin: 0;
  color: var(--ops-muted);
}
.error {
  margin: 0;
  color: var(--ops-fault);
}
.choices {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
  gap: var(--ops-space-3);
  align-items: end;
}
.check {
  display: flex;
  gap: var(--ops-space-2);
  align-items: center;
  min-height: 2.75rem;
}
.actions {
  display: flex;
  gap: var(--ops-space-2);
}
.bed {
  margin: 0;
  display: grid;
  gap: var(--ops-space-2);
}
.bed svg {
  inline-size: 100%;
  max-inline-size: 28rem;
  block-size: auto;
}
.plate {
  fill: var(--ops-raised);
  stroke: var(--ops-border);
  stroke-width: 1;
}
.before {
  fill: none;
  stroke: var(--ops-muted);
  stroke-width: 1;
  stroke-dasharray: 3 2;
}
.after {
  fill: var(--ops-action);
  fill-opacity: 0.35;
  stroke: var(--ops-action);
  stroke-width: 1;
}
figcaption {
  color: var(--ops-muted);
  font-size: var(--ops-text-small);
}
</style>
