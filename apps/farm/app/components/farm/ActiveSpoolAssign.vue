<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { ActiveSpool } from '../../../../../packages/farm-protocol/src/status.ts'
import type { PrinterState } from '../../../../../packages/farm-protocol/src/state.ts'
import {
  activeSpoolStorageKey,
  readActiveSpoolAssignments,
  farmSlotLabel,
  farmSlotViews,
  type SlotBinding,
} from '../../utils/slot-spools.ts'
import FarmSpool from '../spool-art/FarmSpool.vue'
import FarmMaterials from '../FarmMaterials.vue'
import type { SpoolSummary } from '../../../../../packages/farm-protocol/src/inventory.ts'
import { selectionChange } from '../../utils/orca-farm-materials/selection.ts'
import {
  assignmentOptionLabel,
  assignmentSpoolOptions,
  availableAssignmentValue,
} from '../../utils/assignment-spool-options.ts'
import { safeWriteStored, sameSlots } from '../../utils/spool-form-state.ts'

const props = defineProps<{
  activeSpools?: readonly ActiveSpool[]
  availableSpools?: readonly SpoolSummary[]
  farmId: string
  bindings?: Readonly<Record<string, SlotBinding | undefined>>
  printerKey: string
  slots: readonly string[]
  busy?: boolean
  moonrakerManaged?: boolean
  /** Live materials of the printer, to draw each slot's spool. Never last-known ones. */
  materials?: PrinterState['materials']
}>()
const emit = defineEmits<{
  change: [payload: Readonly<Record<string, number>>]
}>()

const draft = ref<Record<string, string>>({})
const errors = ref<Record<string, string>>({})
const staleDrafts = ref<Record<string, boolean>>({})
const assignments = ref<Record<string, number>>({})

function readStored(): Record<string, number> {
  return readActiveSpoolAssignments(props.farmId, props.printerKey)
}

function writeStored(value: Record<string, number>) {
  try {
    safeWriteStored(
      typeof localStorage === 'undefined' ? null : localStorage,
      activeSpoolStorageKey(props.farmId, props.printerKey),
      JSON.stringify(value),
    )
  } catch {
    // Storage may be unavailable in this browser context.
  }
}

function syncDraft() {
  const next: Record<string, string> = {}
  for (const slot of props.slots) {
    const id = assignments.value[slot]
    next[slot] = props.availableSpools
      ? availableAssignmentValue(id, options.value)
      : id === undefined
        ? ''
        : String(id)
  }
  draft.value = next
  staleDrafts.value = Object.fromEntries(
    props.slots.map((slot) => [
      slot,
      assignments.value[slot] !== undefined && next[slot] === '',
    ]),
  )
}

onMounted(() => {
  assignments.value = readStored()
  syncDraft()
  emit('change', { ...assignments.value })
})

watch(
  () => props.slots,
  (slots, previous) => {
    if (!previous || !sameSlots(slots, previous)) syncDraft()
  },
)

watch(
  () => [props.farmId, props.printerKey] as const,
  () => {
    assignments.value = readStored()
    syncDraft()
    emit('change', { ...assignments.value })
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
  () => props.busy === true || props.moonrakerManaged === true,
)

const options = computed(() =>
  assignmentSpoolOptions(props.availableSpools ?? []),
)
watch(options, () => {
  if (!props.availableSpools) return
  for (const slot of props.slots) {
    const value = draft.value[slot] ?? ''
    if (
      value &&
      availableAssignmentValue(Number(value), options.value) !== value
    ) {
      draft.value[slot] = ''
      staleDrafts.value[slot] = true
    }
  }
})
function pick(slot: string, event: Event) {
  if (
    disabled.value ||
    !props.availableSpools ||
    !(event.target instanceof HTMLSelectElement)
  )
    return
  const result = selectionChange(
    slot,
    event.target.value,
    assignments.value,
    options.value,
  )
  if (
    result.kind !== 'ok' ||
    (event.target.value !== '' &&
      availableAssignmentValue(Number(event.target.value), options.value) !==
        event.target.value)
  ) {
    errors.value[slot] = 'Bobina indisponível ou já atribuída a outra bandeja.'
    event.target.value = availableAssignmentValue(
      assignments.value[slot],
      options.value,
    )
    return
  }
  delete errors.value[slot]
  assignments.value = result.assignments
  writeStored(result.assignments)
  syncDraft()
  emit('change', { ...result.assignments })
}

function save(slot: string) {
  if (disabled.value || staleDrafts.value[slot]) return
  const raw = draft.value[slot]?.trim() ?? ''
  const next = { ...assignments.value }
  if (!raw) delete next[slot]
  else if (/^\d{1,15}$/.test(raw)) {
    const id = Number(raw)
    if (
      !Number.isSafeInteger(id) ||
      id < 1 ||
      (props.availableSpools !== undefined &&
        availableAssignmentValue(id, options.value) !== raw) ||
      Object.entries(next).some(([key, value]) => key !== slot && value === id)
    ) {
      errors.value[slot] =
        'Identificador inválido ou bobina já atribuída a outra bandeja.'
      return
    }
    next[slot] = id
  } else return
  delete errors.value[slot]
  assignments.value = next
  writeStored(next)
  syncDraft()
  emit('change', { ...next })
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
      <ul
        v-if="options.length"
        :aria-label="`Bobinas disponíveis para ${label}`"
        class="assignment-candidates"
      >
        <li v-for="spool in options" :key="spool.spoolId">
          <FarmSpool
            :color="spool.colorHex ? `#${spool.colorHex}` : null"
            :fraction="
              spool.remainingPercent === undefined
                ? null
                : spool.remainingPercent / 100
            "
            :size="32"
          />
          <span
            >{{ assignmentOptionLabel(spool)
            }}<template
              v-if="
                Object.entries(assignments).some(
                  ([key, id]) => key !== slotKey && id === spool.spoolId,
                )
              "
            >
              · Já atribuída a outra bandeja</template
            ></span
          >
        </li>
      </ul>
      <select
        :id="`pick-${printerKey}-${slotKey}`"
        :value="availableAssignmentValue(assignments[slotKey], options)"
        :disabled="disabled || !availableSpools"
        @change="pick(slotKey, $event)"
      >
        <option value="">Nenhuma bobina</option>
        <option
          v-for="spool in options"
          :key="spool.spoolId"
          :value="spool.spoolId"
          :disabled="
            Object.entries(assignments).some(
              ([key, id]) => key !== slotKey && id === spool.spoolId,
            )
          "
        >
          {{ assignmentOptionLabel(spool) }}
        </option>
      </select>
      <p
        v-if="
          availableSpools &&
          assignments[slotKey] &&
          !availableAssignmentValue(assignments[slotKey], options)
        "
        role="status"
      >
        Bobina #{{ assignments[slotKey] }} indisponível no inventário atual. A
        atribuição salva permanece até você alterá-la.
      </p>
      <p
        v-if="
          assignments[slotKey] &&
          Object.entries(assignments).some(
            ([key, id]) => key !== slotKey && id === assignments[slotKey],
          )
        "
        role="status"
      >
        Esta bobina também está atribuída a outra bandeja.
      </p>
      <p v-if="errors[slotKey]" role="alert">{{ errors[slotKey] }}</p>
      <p v-if="!availableSpools">Inventário de bobinas indisponível.</p>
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
      Informe o id da bobina no Spoolman para cada ferramenta ou bandeja AMS. A
      escolha permanece após reiniciar.
    </p>
    <ul>
      <li v-for="slot in slots" :key="slot">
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
          v-model="draft[slot]"
          @input="staleDrafts[slot] = false"
          type="text"
          inputmode="numeric"
          pattern="[0-9]*"
          maxlength="15"
          autocomplete="off"
          :disabled="disabled"
          :aria-describedby="`spool-slot-help-${printerKey}`"
        />
        <span v-if="errors[slot]" role="alert">{{ errors[slot] }}</span>
        <button
          type="button"
          :disabled="disabled || staleDrafts[slot]"
          @click="save(slot)"
        >
          Salvar
        </button>
      </li>
    </ul>
    <p :id="`spool-slot-help-${printerKey}`">
      Use o identificador numérico da bobina no Spoolman. Deixe em branco para
      remover a associação.
    </p>
  </section>
</template>

<style scoped>
.assignment-candidates span {
  overflow-wrap: anywhere;
}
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
