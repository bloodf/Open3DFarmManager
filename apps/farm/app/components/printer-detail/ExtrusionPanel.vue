<script setup lang="ts">
import { computed, ref } from 'vue'
import Button from '../ui/Button.vue'
import {
  extrusionValues,
  MAX_EXTRUDE_MM,
  MAX_RETRACT_MM,
  MAX_FEED,
} from '../../utils/orca-extrusion-actions/validation.ts'

const props = defineProps<{
  /** True only when the printer advertises the `extrude` control. */
  advertised: boolean
  /** Tool indexes the printer reports (0 is the first extruder). */
  tools: readonly number[]
  /** False in degraded mode or while printing: the form stays visible but off. */
  canCommand: boolean
  /** Why the control is off; the catalog reason when not advertised. */
  disabledReason?: string
}>()
const emit = defineEmits<{
  (
    e: 'extrude',
    tool: number,
    lengthMm: number,
    feed: number,
    event: Event,
  ): void
}>()

const tool = ref<number>(props.tools[0] ?? 0)
const length = ref('10')
const feed = ref('300')
const note = ref('')
const disabled = computed(() => !props.canCommand || !props.tools.length)

function toolLabel(index: number) {
  return `Ferramenta ${index + 1}`
}

function submit(direction: 1 | -1, event: Event) {
  if (disabled.value) return
  const values = extrusionValues(length.value, feed.value, direction)
  if (values.error !== undefined) {
    note.value = values.error
    return
  }
  note.value = ''
  const selected = props.tools.includes(tool.value)
    ? tool.value
    : props.tools[0]!
  emit('extrude', selected, values.lengthMm, values.feed, event)
}
</script>

<template>
  <section aria-labelledby="extrusion-title">
    <h2 id="extrusion-title">Extrusão</h2>
    <p v-if="!advertised">
      {{ disabledReason ?? 'Esta impressora não anuncia este recurso.' }}
    </p>
    <form v-else class="extrusion" @submit.prevent>
      <p v-if="disabled" id="extrusion-reason" role="status">
        {{
          disabledReason ??
          'Indisponível: o bico precisa estar quente e a impressora parada.'
        }}
      </p>
      <label for="extrusion-tool">Ferramenta</label>
      <select
        id="extrusion-tool"
        v-model.number="tool"
        :disabled="disabled"
        :aria-describedby="disabled ? 'extrusion-reason' : undefined"
      >
        <option v-for="index in tools" :key="index" :value="index">
          {{ toolLabel(index) }}
        </option>
      </select>
      <label for="extrusion-length">Comprimento (mm)</label>
      <input
        id="extrusion-length"
        v-model="length"
        type="number"
        inputmode="decimal"
        min="0.1"
        :max="MAX_EXTRUDE_MM"
        step="0.1"
        :disabled="disabled"
        :aria-describedby="
          disabled
            ? 'extrusion-length-hint extrusion-reason'
            : 'extrusion-length-hint'
        "
      />
      <span id="extrusion-length-hint">
        Extrusão até {{ MAX_EXTRUDE_MM }} mm; retração até
        {{ MAX_RETRACT_MM }} mm.
      </span>
      <label for="extrusion-feed">Velocidade (mm/min)</label>
      <input
        id="extrusion-feed"
        v-model="feed"
        type="number"
        inputmode="numeric"
        min="1"
        :max="MAX_FEED"
        step="1"
        :disabled="disabled"
        :aria-describedby="disabled ? 'extrusion-reason' : undefined"
      />
      <div class="extrusion__actions">
        <Button
          type="button"
          :disabled="disabled"
          :aria-describedby="disabled ? 'extrusion-reason' : undefined"
          @click="submit(1, $event)"
          >Extrudar</Button
        >
        <Button
          type="button"
          :disabled="disabled"
          :aria-describedby="disabled ? 'extrusion-reason' : undefined"
          @click="submit(-1, $event)"
          >Retrair</Button
        >
      </div>
      <p v-if="note" role="status">{{ note }}</p>
    </form>
  </section>
</template>

<style scoped>
.extrusion {
  display: grid;
  gap: var(--space-2);
  max-width: 24rem;
}
.extrusion__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
input,
select {
  font: inherit;
  min-height: 2.75rem;
  max-width: 100%;
}
input:focus-visible,
select:focus-visible {
  outline: var(--focus-ring);
  outline-offset: var(--focus-offset-compact);
}
</style>
