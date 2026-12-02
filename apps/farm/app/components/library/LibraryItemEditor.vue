<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import Button from '../ui/Button.vue'
import ErrorState from '../ui/ErrorState.vue'
import Field from '../ui/Field.vue'
import Skeleton from '../ui/Skeleton.vue'
import {
  applyLoad,
  applySave,
  buildPatch,
  createRequestScope,
  editDraft,
  loadItemMetadata,
  loadTagSuggestions,
  metadataKey,
  METADATA_LIMITS,
  openEditor,
  parseTags,
  prepareSave,
  saveItemMetadata,
  selectTagSuggestion,
  startReload,
  TAG_SUGGESTION_DEBOUNCE_MS,
  tagSuggestionKey,
  tagSuggestionPrefix,
  usableSuggestions,
  type EditorState,
  type ItemMetadata,
  type MetadataDraft,
  type MetadataFetch,
} from '../../utils/library-item-metadata.ts'

const props = defineProps<{
  farmId: string
  itemId: string
  canManage: boolean
}>()
/** Fired only after the server confirmed a metadata change. */
const emit = defineEmits<{ (e: 'changed', item: ItemMetadata): void }>()

const fetcher: MetadataFetch = (url, init) => $fetch(url, init)
const scope = createRequestScope()
const headingId = useId()
const state = ref<EditorState>(
  openEditor(metadataKey(props.farmId, props.itemId)),
)

const saving = computed(() => state.value.phase === 'saving')
const needsReload = computed(() =>
  (['conflict', 'unconfirmed', 'load-error'] as const).some(
    (phase) => phase === state.value.phase,
  ),
)
const editable = computed(
  () => props.canManage && state.value.phase !== 'stopped',
)
const dirty = computed(
  () =>
    !!state.value.item &&
    buildPatch(state.value.item, state.value.draft) !== null,
)
const blockingError = computed(
  () => state.value.phase === 'load-error' && !state.value.item,
)
const savedTags = computed(() => state.value.item?.tags ?? [])
const draftTagCount = computed(
  () => parseTags(state.value.draft.tagsText).length,
)

// Suggestions of tags already used in the farm, for the last tag line only.
interface SuggestionView {
  key: string
  phase: 'loading' | 'ready' | 'error'
  tags: string[]
}
const suggestScope = createRequestScope()
const suggestId = useId()
const tagsInput = ref<HTMLTextAreaElement | null>(null)
const suggestions = ref<SuggestionView | null>(null)
let suggestTimer: ReturnType<typeof setTimeout> | undefined
const suggestPrefix = computed(() =>
  tagSuggestionPrefix(state.value.draft.tagsText),
)
/** Empty when no suggestion request is allowed: read-only, stopped or no item. */
const suggestKey = computed(() =>
  editable.value && state.value.item && suggestPrefix.value !== null
    ? tagSuggestionKey(props.farmId, props.itemId, suggestPrefix.value)
    : '',
)
const currentSuggestions = computed(() =>
  suggestions.value && suggestions.value.key === suggestKey.value
    ? suggestions.value
    : null,
)
const visibleSuggestions = computed(() =>
  currentSuggestions.value?.phase === 'ready'
    ? usableSuggestions(
        currentSuggestions.value.tags,
        state.value.draft.tagsText,
      )
    : [],
)
const suggestMessage = computed(() => {
  const view = currentSuggestions.value
  if (!view || view.phase === 'loading') return 'Buscando etiquetas já usadas…'
  if (view.phase === 'error')
    return 'Não foi possível carregar sugestões. Continue digitando as etiquetas normalmente.'
  return visibleSuggestions.value.length
    ? `${visibleSuggestions.value.length} sugestões disponíveis.`
    : 'Nenhuma etiqueta já usada combina com a última linha.'
})

function stopSuggestions() {
  clearTimeout(suggestTimer)
  suggestScope.cancel()
}

// Each farm, item, permission or prefix change supersedes the previous request.
watch(suggestKey, (key) => {
  stopSuggestions()
  const prefix = suggestPrefix.value
  if (!key || prefix === null) {
    suggestions.value = null
    return
  }
  const farmId = props.farmId
  suggestions.value = { key, phase: 'loading', tags: [] }
  suggestTimer = setTimeout(async () => {
    const ticket = suggestScope.begin(key)
    const result = await loadTagSuggestions(
      fetcher,
      farmId,
      prefix,
      ticket.signal,
    )
    if (!ticket.isCurrent() || suggestKey.value !== key) return
    if (result.kind === 'aborted') return
    suggestions.value =
      result.kind === 'ok'
        ? { key, phase: 'ready', tags: result.tags }
        : { key, phase: 'error', tags: [] }
  }, TAG_SUGGESTION_DEBOUNCE_MS)
})

async function chooseSuggestion(tag: string) {
  const view = currentSuggestions.value
  if (!view) return
  const next = selectTagSuggestion(state.value, view.key, tag)
  if (next === state.value) return
  state.value = {
    ...next,
    status: `Etiqueta “${tag}” colocada na última linha.`,
  }
  await nextTick()
  const input = tagsInput.value
  if (!input) return
  input.focus()
  input.setSelectionRange(input.value.length, input.value.length)
}

async function load() {
  const farmId = props.farmId
  const itemId = props.itemId
  const key = metadataKey(farmId, itemId)
  state.value =
    state.value.key === key ? startReload(state.value) : openEditor(key)
  const ticket = scope.begin(key)
  const result = await loadItemMetadata(fetcher, farmId, itemId, ticket.signal)
  if (!ticket.isCurrent()) return
  state.value = applyLoad(state.value, key, result)
}

async function save() {
  const farmId = props.farmId
  const itemId = props.itemId
  const key = metadataKey(farmId, itemId)
  if (!props.canManage || state.value.key !== key) return
  const prepared = prepareSave(state.value)
  state.value = prepared.state
  if (!prepared.body) return
  const ticket = scope.begin(key)
  const result = await saveItemMetadata(
    fetcher,
    farmId,
    itemId,
    prepared.body,
    ticket.signal,
  )
  if (!ticket.isCurrent()) return
  state.value = applySave(state.value, key, result)
  if (result.kind === 'ok') emit('changed', result.item)
}

function edit(field: keyof MetadataDraft, event: Event) {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement
  state.value = editDraft(state.value, field, target.value)
}

// A different farm, item or permission never inherits a draft or a late answer.
watch(
  () => [props.farmId, props.itemId, props.canManage] as const,
  () => {
    scope.cancel()
    state.value = openEditor(metadataKey(props.farmId, props.itemId))
    void load()
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  scope.cancel()
  stopSuggestions()
})
</script>

<template>
  <section class="item-metadata" :aria-labelledby="headingId">
    <h3 :id="headingId">Dados do item</h3>
    <p v-if="state.status" role="status">{{ state.status }}</p>
    <p v-if="state.alert && !blockingError" role="alert" class="error">
      {{ state.alert }}
    </p>
    <div v-if="state.phase === 'loading' && !state.item" aria-busy="true">
      <Skeleton /><Skeleton />
    </div>
    <ErrorState
      v-else-if="blockingError"
      :level="3"
      title="Dados do item indisponíveis"
      :description="state.alert"
    >
      <Button @click="load">Recarregar dados do item</Button>
    </ErrorState>
    <template v-else-if="state.item">
      <form
        v-if="editable"
        class="editor"
        novalidate
        :aria-busy="saving || state.phase === 'loading'"
        @submit.prevent="save"
      >
        <Field label="Título" :error="state.errors.title">
          <template #default="{ control }">
            <input
              v-bind="control"
              type="text"
              autocomplete="off"
              :value="state.draft.title"
              :readonly="saving"
              @input="edit('title', $event)"
            />
          </template>
        </Field>
        <Field
          label="Etiquetas"
          :hint="`Uma etiqueta por linha (${draftTagCount} de ${METADATA_LIMITS.tags}). Cada uma com até ${METADATA_LIMITS.tag} caracteres.`"
          :error="state.errors.tags"
        >
          <template #default="{ control }">
            <textarea
              v-bind="control"
              ref="tagsInput"
              rows="4"
              :value="state.draft.tagsText"
              :readonly="saving"
              @input="edit('tagsText', $event)"
            />
          </template>
        </Field>
        <div
          v-if="suggestKey"
          class="suggestions"
          role="group"
          :aria-labelledby="suggestId"
        >
          <p :id="suggestId" class="suggestions-label">
            Sugestões para a última linha de etiquetas{{
              suggestPrefix ? ` (começando com “${suggestPrefix}”)` : ''
            }}
          </p>
          <p role="status" class="suggestions-status">{{ suggestMessage }}</p>
          <ul v-if="visibleSuggestions.length" class="suggestion-list">
            <li v-for="tag in visibleSuggestions" :key="tag">
              <Button
                :disabled="saving || state.phase === 'loading'"
                :aria-label="`Usar a etiqueta ${tag} na última linha`"
                @click="chooseSuggestion(tag)"
              >
                {{ tag }}
              </Button>
            </li>
          </ul>
        </div>
        <Field
          label="Observações do item"
          :hint="`Valem para o item, não para uma versão. ${state.draft.notes.length} de ${METADATA_LIMITS.notes} caracteres.`"
          :error="state.errors.notes"
        >
          <template #default="{ control }">
            <textarea
              v-bind="control"
              rows="4"
              :value="state.draft.notes"
              :readonly="saving"
              @input="edit('notes', $event)"
            />
          </template>
        </Field>
        <div class="actions">
          <Button type="submit" :disabled="state.phase !== 'ready'">
            {{ saving ? 'Salvando…' : 'Salvar dados do item' }}
          </Button>
          <Button
            v-if="needsReload"
            :disabled="state.phase === 'loading'"
            @click="load"
          >
            {{
              dirty
                ? 'Recarregar e descartar alterações não salvas'
                : 'Recarregar dados do item'
            }}
          </Button>
        </div>
      </form>
      <dl v-else class="readonly">
        <dt>Título</dt>
        <dd>{{ state.item.title }}</dd>
        <dt>Etiquetas</dt>
        <dd>
          <ul v-if="savedTags.length" class="tags">
            <li v-for="tag in savedTags" :key="tag">{{ tag }}</li>
          </ul>
          <template v-else>Nenhuma etiqueta</template>
        </dd>
        <dt>Observações do item</dt>
        <dd class="notes">{{ state.item.notes || 'Não informadas' }}</dd>
      </dl>
    </template>
  </section>
</template>

<style scoped>
.item-metadata {
  display: grid;
  gap: var(--ops-space-2);
  margin-block-end: var(--ops-space-4);
  overflow-wrap: anywhere;
}
.editor {
  display: grid;
  gap: var(--ops-space-3);
}
.editor input,
.editor textarea {
  inline-size: 100%;
  font: inherit;
}
.editor textarea {
  resize: vertical;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ops-space-2);
}
.readonly {
  display: grid;
  gap: var(--ops-space-1);
  margin: 0;
}
.readonly dt {
  font-weight: 600;
}
.readonly dd {
  margin: 0 0 var(--ops-space-2);
}
.tags {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ops-space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}
.tags li {
  padding: 0 var(--ops-space-2);
  border: 1px solid var(--ops-border);
  border-radius: var(--ops-radius-sm);
}
.notes {
  white-space: pre-wrap;
}
.suggestions {
  display: grid;
  gap: var(--ops-space-1);
}
.suggestions-label {
  margin: 0;
  font-weight: 600;
}
.suggestions-status {
  margin: 0;
}
.suggestion-list {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ops-space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}
.error {
  color: var(--ops-fault);
}
</style>
