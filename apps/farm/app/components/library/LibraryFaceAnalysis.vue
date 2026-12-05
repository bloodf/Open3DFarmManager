<script setup lang="ts">
import { useId } from 'vue'
import Button from '../ui/Button.vue'
import ErrorState from '../ui/ErrorState.vue'

defineProps<{
  selectionLabel: string | null
  state:
    | { status: 'idle'; disabledReason?: string }
    | { status: 'loading' }
    | { status: 'ready'; normal: string; tilt: string; centre: string | null }
    | { status: 'refused'; message: string }
    | { status: 'error'; message: string }
}>()

const emit = defineEmits<{
  analyze: []
  cancel: []
}>()

const titleId = useId()
const reasonId = useId()
</script>

<template>
  <section
    class="face-analysis"
    :aria-labelledby="titleId"
    :aria-busy="state.status === 'loading'"
  >
    <h4 :id="titleId">Análise da face</h4>
    <p v-if="selectionLabel">{{ selectionLabel }}</p>
    <p v-else>Selecione uma face para analisar.</p>

    <div aria-live="polite" aria-atomic="true">
      <p v-if="state.status === 'loading'">Analisando face…</p>
      <p v-else-if="state.status === 'ready' && selectionLabel">
        Análise concluída.
      </p>
      <ErrorState
        v-else-if="state.status === 'refused'"
        :level="3"
        title="Análise indisponível"
        :description="state.message"
      />
      <ErrorState
        v-else-if="state.status === 'error'"
        :level="3"
        title="Não foi possível analisar a face"
        :description="state.message"
      />
    </div>

    <dl v-if="state.status === 'ready' && selectionLabel" class="readout">
      <div>
        <dt>Normal</dt>
        <dd>{{ state.normal }}</dd>
      </div>
      <div>
        <dt>Inclinação</dt>
        <dd>{{ state.tilt }}</dd>
      </div>
      <div>
        <dt>Centro</dt>
        <dd>{{ state.centre ?? 'Indisponível' }}</dd>
      </div>
    </dl>

    <template v-if="state.status === 'idle'">
      <p
        v-if="!selectionLabel || state.disabledReason"
        :id="reasonId"
        class="note"
      >
        {{
          !selectionLabel
            ? 'Selecione uma face para habilitar a análise.'
            : state.disabledReason
        }}
      </p>
      <div class="actions">
        <Button
          :disabled="!selectionLabel || !!state.disabledReason"
          :aria-describedby="
            !selectionLabel || state.disabledReason ? reasonId : undefined
          "
          @click="emit('analyze')"
        >
          Analisar face
        </Button>
      </div>
    </template>
    <div v-else-if="state.status === 'loading'" class="actions">
      <Button @click="emit('cancel')">Cancelar análise</Button>
    </div>
  </section>
</template>

<style scoped>
.face-analysis {
  display: grid;
  gap: var(--space-3);
  min-width: 0;
  overflow-wrap: anywhere;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.readout {
  display: grid;
  gap: var(--space-2);
  margin: 0;
}
.readout dd {
  margin: 0;
}
.note {
  color: var(--text-muted);
}
</style>
