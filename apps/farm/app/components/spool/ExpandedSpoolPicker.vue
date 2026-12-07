<script setup lang="ts">
// SPDX-License-Identifier: AGPL-3.0-or-later
import { computed, ref, watch } from 'vue'
import {
  SpoolInventoryReadReply,
  SpoolReadSearch,
  compareSpoolReadReview,
  type SpoolReadRow,
} from '../../../../../packages/farm-protocol/src/spool-inventory-read.ts'
import { formatWeight } from '../../utils/ui-format.ts'
import Button from '../ui/Button.vue'

type Result = SpoolInventoryReadReply['result']
// The parent verifies eligibility, scope, cursors and freshness. These props
// are presentation inputs; neither eligibility nor a review grants authority.
const props = defineProps<{
  eligible: boolean
  generation: number
  status:
    'empty' | 'loading' | 'refused' | 'expired' | 'changed-generation' | 'ready'
  page: { generation: number; result: Extract<Result, { kind: 'page' }> } | null
  hasPrevious: boolean
  review?: {
    generation: number
    result: Extract<Result, { kind: 'row' }>
  } | null
}>()
const emit = defineEmits<{
  search: [intent: { generation: number; search: string }]
  next: [intent: { generation: number }]
  previous: [intent: { generation: number }]
  select: [intent: { generation: number; spoolId: number }]
  'current-row-review': [intent: { generation: number; spoolId: number }]
}>()
const search = ref('')
const selected = ref<SpoolReadRow | null>(null)
watch(
  () => [props.generation, props.eligible, props.status, props.page],
  () => {
    selected.value = null
    search.value = ''
  },
  { flush: 'sync' },
)
const state = computed(() => {
  if (!props.eligible) return 'refused'
  if (props.status !== 'ready') return props.status
  if (props.page && props.page.generation !== props.generation)
    return 'changed-generation'
  if (!props.page) return 'empty'
  if (props.page.result.rows.length > 2) return 'over-two-rows'
  const parsed = SpoolInventoryReadReply.shape.result.safeParse(
    props.page.result,
  )
  if (!parsed.success || parsed.data.kind !== 'page') return 'refused'
  return 'ready'
})
const page = computed(() =>
  state.value === 'ready' ? props.page?.result : null,
)
const messages = {
  empty: 'Nenhuma página de bobinas recebida.',
  loading: 'Carregando bobinas.',
  refused: 'Consulta de bobinas indisponível para este contexto.',
  expired: 'A página de bobinas expirou. Faça uma nova busca.',
  'changed-generation': 'O contexto mudou. Faça uma nova busca.',
  'over-two-rows': 'Página recusada: o limite é de duas bobinas.',
  ready: '',
}
const validSearch = computed(
  () => SpoolReadSearch.safeParse(search.value).success,
)
const canSearch = computed(
  () => props.eligible && props.status !== 'loading' && validSearch.value,
)
function submitSearch() {
  if (canSearch.value)
    emit('search', { generation: props.generation, search: search.value })
}
function navigate(direction: 'next' | 'previous') {
  if (
    !page.value ||
    (direction === 'next' ? !page.value.nextCursor : !props.hasPrevious)
  )
    return
  if (direction === 'next') emit('next', { generation: props.generation })
  else emit('previous', { generation: props.generation })
}
function select(row: SpoolReadRow) {
  if (!page.value || row.archived || !page.value.rows.includes(row)) return
  selected.value = row
  emit('select', { generation: props.generation, spoolId: row.spoolId })
}
function requestReview() {
  if (!page.value || !selected.value) return
  emit('current-row-review', {
    generation: props.generation,
    spoolId: selected.value.spoolId,
  })
}
const reviewText = computed(() => {
  if (!page.value || !selected.value || !props.review) return ''
  if (props.review.generation !== props.generation)
    return 'A revisão pertence a outro contexto.'
  const parsed = SpoolInventoryReadReply.shape.result.safeParse(
    props.review.result,
  )
  if (
    !parsed.success ||
    parsed.data.kind !== 'row' ||
    (parsed.data.row && parsed.data.row.spoolId !== selected.value.spoolId)
  )
    return 'Revisão indisponível.'
  const comparison = compareSpoolReadReview(selected.value, parsed.data.row)
  return {
    absent: 'A bobina não está mais disponível.',
    archived: 'A bobina foi arquivada.',
    changed: 'Os dados da bobina mudaram. Revise uma nova página.',
    equal: 'Os dados conferem nesta revisão. Nenhuma bobina foi atribuída.',
  }[comparison]
})
</script>

<template>
  <section
    class="expanded-spool-picker"
    aria-label="Consulta ampliada de bobinas"
  >
    <p>Seleção para revisão. Nenhuma bobina será atribuída.</p>
    <p role="status" aria-live="polite">{{ messages[state] }}</p>
    <template v-if="eligible">
      <form @submit.prevent="submitSearch">
        <label>
          Buscar bobinas
          <input
            v-model="search"
            type="search"
            maxlength="64"
            :disabled="status === 'loading'"
          />
        </label>
        <p v-if="!validSearch" role="alert">
          Use até 64 caracteres, sem espaços nas extremidades ou caracteres de
          controle.
        </p>
        <Button type="submit" :disabled="!canSearch">Buscar</Button>
      </form>
      <template v-if="page">
        <p v-if="!page.rows.length" role="status">Nenhuma bobina encontrada.</p>
        <ul v-else>
          <li v-for="row in page.rows" :key="row.spoolId">
            <strong>{{ row.name ?? 'Nome não informado' }}</strong>
            <dl>
              <dt>Material</dt>
              <dd>{{ row.material ?? 'Não informado' }}</dd>
              <dt>Cor</dt>
              <dd>{{ row.colorHex ?? 'Não informada' }}</dd>
              <dt>Peso restante</dt>
              <dd>
                {{
                  row.remainingGrams === null
                    ? 'Não informado'
                    : formatWeight(row.remainingGrams)
                }}
              </dd>
              <dt>Localização</dt>
              <dd>{{ row.location ?? 'Não informada' }}</dd>
              <dt>Situação</dt>
              <dd>{{ row.archived ? 'Arquivada' : 'Não arquivada' }}</dd>
            </dl>
            <Button
              :disabled="row.archived"
              :aria-pressed="selected?.spoolId === row.spoolId"
              @click="select(row)"
              >Selecionar {{ row.name ?? 'bobina' }} para revisão</Button
            >
          </li>
        </ul>
        <nav aria-label="Páginas de bobinas">
          <Button :disabled="!hasPrevious" @click="navigate('previous')"
            >Página anterior</Button
          >
          <Button :disabled="!page.nextCursor" @click="navigate('next')"
            >Próxima página</Button
          >
        </nav>
        <Button v-if="selected" @click="requestReview"
          >Revisar dados atuais da bobina selecionada</Button
        >
        <p v-if="reviewText" role="status">{{ reviewText }}</p>
      </template>
    </template>
  </section>
</template>

<style scoped>
.expanded-spool-picker,
form,
li,
nav {
  display: grid;
  gap: var(--space-3);
}
ul {
  list-style: none;
  padding: 0;
}
li {
  padding: var(--space-3);
  border: 1px solid var(--border);
  overflow-wrap: anywhere;
}
dl {
  margin: 0;
}
dd {
  margin: 0 0 var(--space-2);
}
input {
  display: block;
  width: 100%;
  min-height: 2.75rem;
  box-sizing: border-box;
  font: inherit;
}
input:focus-visible {
  outline: var(--focus-ring);
  outline-offset: var(--focus-offset-compact);
}
</style>
