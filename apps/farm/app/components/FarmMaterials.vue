<script setup lang="ts">
import type { ActiveSpool } from '../../../../packages/farm-protocol/src/status.ts'
import { computed } from 'vue'
import type { PrinterState } from '../../../../packages/farm-protocol/src/state.ts'
import { farmSlotViews, type SlotBinding } from '../utils/slot-spools.ts'
import FarmSlot from './spool-art/FarmSlot.vue'
import {
  normHex,
  selectionForSlot,
} from '../utils/orca-farm-materials/selection.ts'

const props = withDefaults(
  defineProps<{
    materials: PrinterState['materials']
    activeSpools?: readonly ActiveSpool[]
    /** Spoolman weights of the spool verified as bound to each slot. */
    bindings?: Readonly<Record<string, SlotBinding | undefined>>
    hideHeading?: boolean
    heading?: string
    headingLevel?: 2 | 3 | 4
  }>(),
  { bindings: undefined, heading: 'Materiais', headingLevel: 4 },
)
const trays = computed(() =>
  farmSlotViews(
    props.materials,
    props.bindings,
    props.activeSpools?.map((spool) =>
      selectionForSlot(spool.slot, props.activeSpools ?? []).kind === 'conflict'
        ? { slot: spool.slot, spoolId: spool.spoolId }
        : spool,
    ),
  ),
)
</script>

<template>
  <section v-if="trays !== undefined" :aria-label="heading">
    <component v-if="!hideHeading" :is="`h${headingLevel}`">{{
      heading
    }}</component>
    <p v-if="!trays.length">Nenhuma bandeja informada.</p>
    <ul v-else class="farm-materials">
      <li v-for="tray in trays" :key="tray.key">
        <FarmSlot
          :label="tray.label"
          :material="tray.material"
          :color="normHex(tray.color) || null"
          :color-name="tray.color && `Cor ${tray.color}`"
          :printer-percent="tray.printerPercent"
          :spoolman-percent="tray.spoolmanPercent"
          :spoolman-remaining-weight="tray.spoolmanRemainingWeight"
          :spoolman-initial-weight="tray.spoolmanInitialWeight"
          :active="tray.active"
          :low="tray.low"
        >
          <template v-if="tray.active" #state>
            <strong>Bandeja ativa</strong>
          </template>
          <p
            v-if="
              selectionForSlot(tray.key, activeSpools ?? []).kind === 'conflict'
            "
            role="status"
          >
            Há mais de uma bobina selecionada para esta bandeja.
          </p>
          <p
            v-else-if="
              selectionForSlot(tray.key, activeSpools ?? []).kind ===
              'unavailable'
            "
            role="status"
          >
            Dados da bobina selecionada indisponíveis.
          </p>
          <slot name="selection" :slot-key="tray.key" :label="tray.label" />
        </FarmSlot>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.farm-materials {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 13rem), 1fr));
  gap: var(--ops-space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
</style>
