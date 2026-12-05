<script setup lang="ts">
import { computed } from 'vue'
import Button from '../ui/Button.vue'
import {
  selectedPreview,
  type KobraFilePickerState,
} from '../../utils/kobra-file-picker.ts'

const props = defineProps<{
  idPrefix: string
  state: KobraFilePickerState
  canRefresh: boolean
  /** Existing availability reason shown when the list cannot be read. */
  refreshReason?: string
}>()
const emit = defineEmits<{ select: [name: string]; refresh: [] }>()

const preview = computed(() => selectedPreview(props.state))
const helpId = computed(() => `${props.idPrefix}-refresh-help`)
</script>

<template>
  <div class="kobra-file-picker">
    <label :for="`${idPrefix}-select`">Arquivos na impressora</label>
    <select
      :id="`${idPrefix}-select`"
      class="kobra-file-select"
      :value="state.selectedName"
      :disabled="state.status !== 'ready' || !state.rows.length"
      @change="emit('select', ($event.target as HTMLSelectElement).value)"
    >
      <option value="">Selecione um arquivo</option>
      <option v-for="row in state.rows" :key="row.name" :value="row.name">
        {{ row.name }}
      </option>
    </select>
    <p v-if="!canRefresh && refreshReason" :id="helpId" class="control-help">
      {{ refreshReason }}
    </p>
    <Button
      :disabled="!canRefresh || state.status === 'loading'"
      :aria-describedby="!canRefresh && refreshReason ? helpId : undefined"
      @click="emit('refresh')"
    >
      Atualizar lista
    </Button>
    <p v-if="state.status === 'loading'" role="status">Carregando arquivos…</p>
    <p v-else-if="state.status === 'ready' && !state.rows.length" role="status">
      Nenhum arquivo encontrado.
    </p>
    <p v-else-if="state.status === 'error'" role="alert">
      Não foi possível listar os arquivos. Informe o nome manualmente.
    </p>
    <dl v-if="preview" class="kobra-file-preview">
      <dt>Arquivo</dt>
      <dd>{{ preview.name }}</dd>
      <dt>Tempo estimado</dt>
      <dd>{{ preview.duration }}</dd>
      <dt>Camadas</dt>
      <dd>{{ preview.layers }}</dd>
    </dl>
  </div>
</template>

<style scoped>
.kobra-file-picker {
  display: grid;
  gap: var(--space-2);
}
.kobra-file-select {
  max-width: 100%;
  min-height: 2.75rem;
}
.kobra-file-preview {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: var(--space-1) var(--space-3);
  margin: 0;
}
.kobra-file-preview dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
