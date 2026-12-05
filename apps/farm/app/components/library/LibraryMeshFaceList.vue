<script setup lang="ts">
import Button from '../ui/Button.vue'

defineProps<{
  rows: readonly {
    selectionKey: string
    triangleIndex: number
    label: string
    description: string
  }[]
  currentSelection: string | null
  page: number
  hasNextPage: boolean
  canSelect: boolean
  disabledReason?: string
}>()

const emit = defineEmits<{
  (
    event: 'choose',
    selection: { selectionKey: string; triangleIndex: number },
  ): void
  (event: 'pagechange', page: number): void
}>()
</script>

<template>
  <section class="face-list" aria-label="Faces da malha">
    <p v-if="!canSelect && disabledReason" class="reason">
      {{ disabledReason }}
    </p>
    <p v-if="rows.length === 0">Nenhuma face disponível nesta página.</p>
    <ul v-else class="faces">
      <li v-for="row in rows.slice(0, 20)" :key="row.selectionKey" class="face">
        <Button
          class="face-button"
          :disabled="!canSelect"
          :aria-pressed="currentSelection === row.selectionKey"
          @click="
            emit('choose', {
              selectionKey: row.selectionKey,
              triangleIndex: row.triangleIndex,
            })
          "
        >
          <span class="face-label">{{ row.label }}</span>
          <span class="face-description">{{ row.description }}</span>
          <span v-if="currentSelection === row.selectionKey">Selecionada</span>
        </Button>
      </li>
    </ul>
    <nav class="pagination" aria-label="Páginas de faces">
      <Button :disabled="page <= 1" @click="emit('pagechange', page - 1)"
        >Anterior</Button
      >
      <span aria-live="polite">Página {{ page }}</span>
      <Button :disabled="!hasNextPage" @click="emit('pagechange', page + 1)"
        >Próxima</Button
      >
    </nav>
  </section>
</template>

<style scoped>
.face-list,
.face-button {
  min-width: 0;
  overflow-wrap: anywhere;
}
.reason,
.face-description {
  color: var(--ops-muted);
}
.faces {
  display: grid;
  gap: var(--ops-space-2);
  padding: 0;
  list-style: none;
}
.face-button {
  display: flex;
  width: 100%;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--ops-space-1);
  text-align: left;
}
.face-button[aria-pressed='true'] {
  border-width: 2px;
}
.face-label {
  font-weight: 600;
}
.pagination {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ops-space-2);
}
</style>
