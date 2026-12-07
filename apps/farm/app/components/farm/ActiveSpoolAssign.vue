<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ActiveSpool } from '../../../../../packages/farm-protocol/src/status.ts'
import type { PrinterState } from '../../../../../packages/farm-protocol/src/state.ts'
import {
  farmSlotLabel,
  farmSlotViews,
  type SlotBinding,
} from '../../utils/slot-spools.ts'
import FarmSpool from '../spool-art/FarmSpool.vue'
import FarmMaterials from '../FarmMaterials.vue'
import ExpandedSpoolPicker from '../spool/ExpandedSpoolPicker.vue'
import Button from '../ui/Button.vue'
import type { ExpandedSpoolPickerController } from '../../composables/useExpandedSpoolPicker.ts'
import { pickerSpools } from '../../utils/orca-farm-materials/selection.ts'
import { sameSlots } from '../../utils/spool-form-state.ts'
import {
  parseActiveSpoolIdEntry,
  planActiveSpoolSave,
} from '../../utils/active-spool-input.ts'
import {
  checkSpoolConfirmation,
  confirmSpoolDraft,
  createSpoolDraft,
  draftMatchesContext,
  loadActiveSpoolSelection,
  removeSpoolSelection,
  repairSpoolDraft,
  unavailableSpoolSlots,
  type ActiveSpoolSelection,
  type SpoolConfirmationBlock,
  type SpoolConfirmationContext,
  type SpoolConfirmationDraft,
  type SpoolStorageFailure,
} from '../../utils/active-spool-confirmation.ts'

const props = defineProps<{
  activeSpools?: readonly ActiveSpool[]
  farmId: string
  /**
   * Selected farm, authenticated assignment and current inventory service,
   * read again at confirmation time. Absent context means read only.
   */
  spoolContext?: () => SpoolConfirmationContext | null
  bindings?: Readonly<Record<string, SlotBinding | undefined>>
  printerKey: string
  slots: readonly string[]
  busy?: boolean
  moonrakerManaged?: boolean
  /** Live materials of the printer, to draw each slot's spool. Never last-known ones. */
  materials?: PrinterState['materials']
  /**
   * Expanded spool query for this assignment. Absent when no trusted live
   * service exists, which keeps the legacy view exactly as it was.
   */
  expandedPicker?: ExpandedSpoolPickerController | null
}>()
const emit = defineEmits<{
  /** Emitted only after a successful local storage write. */
  change: [selection: ActiveSpoolSelection]
}>()

const context = computed(() => props.spoolContext?.() ?? null)
const scopeKey = computed(() => {
  const scope = context.value?.scope
  return scope
    ? [scope.farmId, scope.printerKey, scope.assignmentId, scope.agentId].join(
        '|',
      )
    : ''
})
const selection = ref<ActiveSpoolSelection | null>(null)
const loadFailure = ref<'scope' | 'data' | 'read' | null>(null)
const drafts = ref<Record<string, SpoolConfirmationDraft>>({})
const manual = ref<Record<string, string>>({})
const errors = ref<Record<string, string>>({})
const notices = ref<Record<string, string>>({})

function storage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function load() {
  drafts.value = {}
  manual.value = {}
  errors.value = {}
  notices.value = {}
  const scope = context.value?.scope
  if (!scope) {
    selection.value = null
    loadFailure.value = null
    return
  }
  const result = loadActiveSpoolSelection(storage(), scope)
  selection.value = result.kind === 'ready' ? result.selection : null
  loadFailure.value = result.kind === 'invalid' ? result.reason : null
}

function onStorage() {
  load()
}
onMounted(() => {
  load()
  window.addEventListener('storage', onStorage)
})
onBeforeUnmount(() => window.removeEventListener('storage', onStorage))
watch(scopeKey, load)

// A farm, view, assignment or service change discards open drafts.
watch(context, (current) => {
  for (const [slot, draft] of Object.entries(drafts.value))
    if (!draftMatchesContext(draft, current)) {
      dropDraft(slot)
      notices.value = {
        ...notices.value,
        [slot]: 'O contexto mudou. A seleção não confirmada foi descartada.',
      }
    }
})
watch(
  () => props.slots,
  (slots, previous) => {
    if (previous && !sameSlots(slots, previous)) manual.value = {}
  },
)

const spools = computed(
  () =>
    new Map(
      (
        farmSlotViews(props.materials, props.bindings, props.activeSpools) ?? []
      ).map((v) => [v.key, v]),
    ),
)
function fractionOf(slot: string): number | null {
  const level = spools.value.get(slot)?.level
  return level?.kind === 'known' ? level.fraction : null
}

const disabled = computed(
  () =>
    props.busy === true ||
    props.moonrakerManaged === true ||
    !context.value?.live ||
    (!selection.value &&
      (loadFailure.value === null || loadFailure.value === 'read')),
)
const currentService = computed(() => {
  const service = context.value?.service
  return service?.kind === 'current' ? service : null
})
const options = computed(() => pickerSpools(currentService.value?.spools ?? []))
const supportedSlots = computed(() => context.value?.slots ?? [])
// Slot a row chosen in the expanded query is pre-filled into. It is only the
// target of the pre-fill; the existing confirmation grants are untouched.
const expandedSlot = ref('')
watch(
  supportedSlots,
  (slots) => {
    if (!slots.includes(expandedSlot.value)) expandedSlot.value = slots[0] ?? ''
  },
  { immediate: true },
)
const unavailableSlots = computed(() =>
  unavailableSpoolSlots(selection.value, supportedSlots.value),
)
// Repair can validate only a new choice; no old selection is trusted.
const guardSelection = computed(
  () =>
    selection.value ??
    (loadFailure.value && context.value
      ? { scope: context.value.scope, confirmed: {}, unconfirmed: {} }
      : null),
)

/** Spool id shown for a slot: draft first, then saved selections. */
function shownId(slot: string): number | undefined {
  return (
    drafts.value[slot]?.spoolId ??
    selection.value?.confirmed[slot]?.spoolId ??
    selection.value?.unconfirmed[slot]
  )
}
function usedElsewhere(slot: string, spoolId: number) {
  return props.slots.some(
    (other) => other !== slot && shownId(other) === spoolId,
  )
}
function confirmedElsewhere(slot: string): boolean {
  const binding = selection.value?.confirmed[slot]
  return (
    !!binding &&
    (!currentService.value ||
      binding.serviceId !== currentService.value.serviceId)
  )
}
function hasSaved(slot: string) {
  return (
    !!selection.value &&
    (slot in selection.value.confirmed || slot in selection.value.unconfirmed)
  )
}

function dropDraft(slot: string) {
  drafts.value = Object.fromEntries(
    Object.entries(drafts.value).filter(([key]) => key !== slot),
  )
}
function clearMessages(slot: string) {
  const keep = ([key]: [string, string]) => key !== slot
  errors.value = Object.fromEntries(Object.entries(errors.value).filter(keep))
  notices.value = Object.fromEntries(Object.entries(notices.value).filter(keep))
}
function setDraft(slot: string, spoolId: number) {
  const current = context.value
  if (!current || disabled.value) return
  clearMessages(slot)
  drafts.value = {
    ...drafts.value,
    [slot]: createSpoolDraft(current, slot, spoolId),
  }
}

const blockMessages: Record<SpoolConfirmationBlock, string> = {
  context: 'O contexto mudou. Selecione a bobina novamente.',
  observation:
    'Confirmação indisponível sem dados atuais e conexão direta com a impressora.',
  moonraker: 'A bobina ativa é gerenciada pelo Spoolman no Moonraker.',
  service: 'Serviço de bobinas indisponível ou diferente do selecionado.',
  slot: 'Esta bandeja não está informada pela impressora agora.',
  absent:
    'Bobina fora do inventário atual. Não é possível confirmá-la agora; a seleção foi mantida.',
  duplicate:
    'O inventário informa esta bobina mais de uma vez. Não é possível confirmá-la.',
  archived: 'Bobina arquivada não pode ser confirmada.',
  assigned: 'Esta bobina já está atribuída a outra bandeja.',
}
const failureMessages: Record<SpoolStorageFailure, string> = {
  write:
    'Não foi possível salvar neste navegador. A bobina continua sem confirmação.',
  read: 'Armazenamento do navegador indisponível. Nada foi salvo.',
  data: 'A seleção salva neste navegador está ilegível. Nada foi salvo.',
  scope: 'A seleção salva pertence a outra impressora ou atribuição.',
}

function blockReason(slot: string): SpoolConfirmationBlock | null {
  const draft = drafts.value[slot]
  if (!draft) return null
  const check = checkSpoolConfirmation(
    draft,
    context.value,
    guardSelection.value,
  )
  return check.kind === 'blocked' ? check.reason : null
}

function pick(slot: string, event: Event) {
  if (disabled.value || !(event.target instanceof HTMLSelectElement)) return
  const entry = parseActiveSpoolIdEntry(event.target.value)
  if (entry.kind === 'id') setDraft(slot, entry.id)
  else {
    dropDraft(slot)
    clearMessages(slot)
  }
}

function draftManual(slot: string) {
  const plan = planActiveSpoolSave({
    assignments: {},
    slot,
    raw: manual.value[slot],
    disabled: disabled.value,
  })
  if (plan.kind === 'blocked') return
  if (plan.kind === 'refused') {
    errors.value = {
      ...errors.value,
      [slot]: 'Identificador inválido. Use um número inteiro positivo.',
    }
    return
  }
  if (plan.kind === 'cleared') {
    dropDraft(slot)
    clearMessages(slot)
    return
  }
  setDraft(slot, plan.id)
}

function confirm(slot: string, repair = false) {
  const draft = drafts.value[slot]
  if (!draft) return
  // Read the context again now: it may have changed since the last render.
  const input = {
    storage: storage(),
    draft,
    context: props.spoolContext?.() ?? null,
    selection: selection.value,
  }
  const outcome = repair ? repairSpoolDraft(input) : confirmSpoolDraft(input)
  if (outcome.kind === 'blocked') {
    errors.value = { ...errors.value, [slot]: blockMessages[outcome.reason] }
    return
  }
  if (outcome.kind === 'failed') {
    errors.value = { ...errors.value, [slot]: failureMessages[outcome.reason] }
    if (outcome.reason === 'scope' || outcome.reason === 'data') {
      loadFailure.value = outcome.reason
      selection.value = null
    }
    return
  }
  selection.value = outcome.selection
  loadFailure.value = null
  dropDraft(slot)
  clearMessages(slot)
  notices.value = {
    ...notices.value,
    [slot]: 'Bobina confirmada nesta bandeja.',
  }
  emit('change', outcome.selection)
}

function remove(slot: string) {
  const current = selection.value
  const scope = context.value?.scope
  if (!current || !scope) return
  const outcome = removeSpoolSelection({
    storage: storage(),
    selection: current,
    scope,
    slot,
  })
  if (outcome.kind === 'failed') {
    errors.value = { ...errors.value, [slot]: failureMessages[outcome.reason] }
    return
  }
  selection.value = outcome.selection
  loadFailure.value = null
  dropDraft(slot)
  clearMessages(slot)
  manual.value = { ...manual.value, [slot]: '' }
  notices.value = { ...notices.value, [slot]: 'Associação removida.' }
  emit('change', outcome.selection)
}

/**
 * A row chosen in the expanded query only pre-fills the existing manual
 * identifier field. It creates no draft, saves nothing, binds no spool and
 * dispatches no command: the user still presses “Selecionar” and then confirms
 * under the pre-existing edit and confirmation grants.
 */
function prefillFromExpanded(intent: { generation: number; spoolId: number }) {
  const picker = props.expandedPicker
  const slot = expandedSlot.value
  if (!picker || !slot || disabled.value) return
  // An intent from a context that has already changed is dropped.
  if (intent.generation !== picker.view.generation) return
  clearMessages(slot)
  manual.value = { ...manual.value, [slot]: String(intent.spoolId) }
  notices.value = {
    ...notices.value,
    [slot]: `Bobina #${intent.spoolId} preenchida pela consulta ampliada. Use “Selecionar” e depois confirme.`,
  }
}

function onExpandedSelect(intent: { generation: number; spoolId: number }) {
  // Review evidence for the query, plus the local pre-fill above.
  props.expandedPicker?.select(intent)
  prefillFromExpanded(intent)
}
</script>

<template>
  <FarmMaterials
    :materials="materials"
    :bindings="bindings"
    :active-spools="activeSpools"
  >
    <template #selection="{ slotKey, label }">
      <label :for="`pick-${printerKey}-${slotKey}`"
        >Bobina para {{ label }}</label
      >
      <select
        :id="`pick-${printerKey}-${slotKey}`"
        :value="shownId(slotKey) ?? ''"
        :disabled="
          disabled || !currentService || !supportedSlots.includes(slotKey)
        "
        :aria-describedby="`spool-state-${printerKey}-${slotKey}`"
        @change="pick(slotKey, $event)"
      >
        <option value="">Nenhuma bobina</option>
        <option
          v-if="
            shownId(slotKey) &&
            !options.some((s) => s.spoolId === shownId(slotKey))
          "
          :value="shownId(slotKey)"
          disabled
        >
          Bobina selecionada indisponível
        </option>
        <option
          v-for="spool in options"
          :key="spool.spoolId"
          :value="spool.spoolId"
          :disabled="usedElsewhere(slotKey, spool.spoolId)"
        >
          {{ spool.name || spool.material || 'Bobina' }} #{{ spool.spoolId }} ·
          {{ spool.colorHex ? `#${spool.colorHex}` : 'Cor não informada' }} ·
          {{
            spool.remainingGrams === null
              ? 'Quantidade desconhecida'
              : `${spool.remainingGrams} g`
          }}
        </option>
      </select>
      <p v-if="!currentService">Inventário de bobinas indisponível.</p>
      <p v-else-if="!options.length">
        Nenhuma bobina disponível no inventário.
      </p>
    </template>
  </FarmMaterials>
  <section
    class="active-spool-assign"
    :aria-labelledby="`active-spool-${printerKey}`"
  >
    <h4 :id="`active-spool-${printerKey}`">Bobina ativa por ferramenta</h4>
    <p v-if="moonrakerManaged" role="status">
      A bobina ativa vem do Spoolman no Moonraker desta impressora. A atribuição
      manual fica desligada enquanto essa fonte estiver disponível.
    </p>
    <p v-else>
      Escolha ou informe o id da bobina no Spoolman e confirme cada bandeja. A
      seleção só vale depois de confirmada no serviço atual e não envia comandos
      à impressora.
    </p>
    <p v-if="currentService">
      Serviço de bobinas atual:
      <span class="opaque">{{ currentService.serviceId.slice(0, 8) }}</span>
    </p>
    <p v-if="loadFailure" role="alert">
      {{
        loadFailure === 'read'
          ? 'Armazenamento do navegador indisponível. As bobinas salvas não podem ser lidas nem confirmadas.'
          : 'A seleção salva neste navegador está ilegível ou pertence a outra atribuição. Escolha novamente uma bobina e use “Corrigir seleção salva e confirmar”. Isso substitui todas as associações antigas neste navegador.'
      }}
    </p>
    <ul>
      <li v-for="slot in supportedSlots" :key="slot">
        <FarmSpool
          announce-level
          v-if="spools.get(slot)"
          :color="spools.get(slot)?.color"
          :fraction="fractionOf(slot)"
          :size="32"
        />
        <label :for="`spool-slot-${printerKey}-${slot}`">
          {{ farmSlotLabel(slot) }}
          <template v-if="spools.get(slot)">
            · {{ spools.get(slot)?.material }}
            <template v-if="!spools.get(slot)?.color">
              · Cor não informada
            </template>
          </template>
        </label>
        <input
          :id="`spool-slot-${printerKey}-${slot}`"
          v-model="manual[slot]"
          type="text"
          inputmode="numeric"
          pattern="[0-9]*"
          maxlength="15"
          autocomplete="off"
          :disabled="disabled"
          :aria-describedby="`spool-slot-help-${printerKey} spool-state-${printerKey}-${slot}`"
        />
        <button type="button" :disabled="disabled" @click="draftManual(slot)">
          Selecionar
        </button>
        <p :id="`spool-state-${printerKey}-${slot}`">
          <template v-if="drafts[slot]">
            Bobina #{{ drafts[slot]?.spoolId }} selecionada, ainda não
            confirmada.
          </template>
          <template v-else-if="selection?.confirmed[slot]">
            Bobina #{{ selection?.confirmed[slot]?.spoolId }} confirmada no
            serviço
            <span class="opaque">{{
              selection?.confirmed[slot]?.serviceId.slice(0, 8)
            }}</span>.
            <template v-if="confirmedElsewhere(slot)">
              O serviço atual é outro ou está indisponível. Confirme a bobina no
              serviço atual.
            </template>
          </template>
          <template v-else-if="selection?.unconfirmed[slot]">
            Bobina #{{ selection?.unconfirmed[slot] }} sem confirmação. Confirme
            a bobina no serviço atual.
          </template>
          <template v-else>Nenhuma bobina confirmada.</template>
        </p>
        <button
          v-if="
            !drafts[slot] &&
            (selection?.unconfirmed[slot] || confirmedElsewhere(slot))
          "
          type="button"
          :disabled="disabled || !currentService"
          @click="setDraft(slot, shownId(slot) ?? 0)"
        >
          Selecionar novamente para confirmar
        </button>
        <button
          v-if="drafts[slot]"
          type="button"
          :disabled="disabled || blockReason(slot) !== null"
          :aria-describedby="`spool-block-${printerKey}-${slot}`"
          @click="confirm(slot, loadFailure !== null)"
        >
          {{
            loadFailure
              ? 'Corrigir seleção salva e confirmar'
              : 'Confirmar bobina nesta bandeja'
          }}
        </button>
        <span
          v-if="drafts[slot] && blockReason(slot)"
          :id="`spool-block-${printerKey}-${slot}`"
          role="status"
        >
          {{ blockMessages[blockReason(slot) ?? 'context'] }}
        </span>
        <button v-if="hasSaved(slot)" type="button" @click="remove(slot)">
          Remover associação
        </button>
        <span v-if="errors[slot]" role="alert">{{ errors[slot] }}</span>
        <span v-else-if="notices[slot]" role="status">{{ notices[slot] }}</span>
      </li>
      <li v-for="slot in unavailableSlots" :key="`saved-${slot}`">
        <p>
          Seleção salva indisponível: {{ farmSlotLabel(slot) }} · Bobina #{{
            shownId(slot)
          }}. Sem confirmação no contexto atual. Esta bandeja não está informada
          pela impressora agora.
        </p>
        <button
          type="button"
          :aria-label="`Remover associação salva de ${farmSlotLabel(slot)}`"
          @click="remove(slot)"
        >
          Remover associação
        </button>
        <span v-if="errors[slot]" role="alert">{{ errors[slot] }}</span>
      </li>
    </ul>
    <p :id="`spool-slot-help-${printerKey}`">
      Use o identificador numérico da bobina no Spoolman. Somente bobinas
      presentes no inventário atual podem ser confirmadas. Remover a associação
      vale apenas neste navegador.
    </p>
    <div v-if="expandedPicker" class="expanded-inventory">
      <Button
        v-if="!expandedPicker.view.expanded"
        @click="expandedPicker.openPicker()"
      >
        Consultar inventário ampliado
      </Button>
      <template v-else>
        <Button @click="expandedPicker.closePicker()">
          Fechar consulta ampliada
        </Button>
        <template v-if="supportedSlots.length > 1">
          <label :for="`expanded-slot-${printerKey}`">
            Bandeja de destino da seleção ampliada
          </label>
          <select :id="`expanded-slot-${printerKey}`" v-model="expandedSlot">
            <option v-for="slot in supportedSlots" :key="slot" :value="slot">
              {{ farmSlotLabel(slot) }}
            </option>
          </select>
        </template>
        <ExpandedSpoolPicker
          :eligible="expandedPicker.view.eligible"
          :generation="expandedPicker.view.generation"
          :status="expandedPicker.view.status"
          :page="expandedPicker.view.page"
          :has-previous="expandedPicker.view.hasPrevious"
          :review="expandedPicker.view.review"
          @search="expandedPicker.search"
          @next="expandedPicker.next"
          @previous="expandedPicker.previous"
          @select="onExpandedSelect"
          @current-row-review="expandedPicker.review"
        />
      </template>
    </div>
  </section>
</template>

<style scoped>
.active-spool-assign {
  margin: 1rem 0;
}
ul {
  list-style: none;
  padding: 0;
  margin: 0.5rem 0 0;
}
li {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
  margin-bottom: 0.5rem;
}
label {
  font-weight: 600;
  min-width: 6rem;
}
input {
  max-width: 10rem;
}
</style>
