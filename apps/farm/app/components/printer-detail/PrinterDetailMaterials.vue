<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee:ui/src/components/HeadCard.vue
// See THIRD_PARTY_NOTICES.md.
import { computed } from 'vue'
import type { ActiveSpool } from '../../../../../packages/farm-protocol/src/status.ts'
import type { PrinterState } from '../../../../../packages/farm-protocol/src/state.ts'
import type { SlotBinding } from '../../utils/slot-spools.ts'
import FarmMaterials from '../FarmMaterials.vue'
import FarmSlot from '../spool-art/FarmSlot.vue'
import {
  isU1Model,
  u1MaterialViews,
} from '../../utils/orca-u1-materials/view.ts'

const props = withDefaults(
  defineProps<{
    materials: PrinterState['materials']
    activeSpools?: readonly ActiveSpool[]
    historical?: boolean
    bindings?: Readonly<Record<string, SlotBinding | undefined>>
    heading?: string
    model?: string
  }>(),
  { heading: 'Bandejas de filamento' },
)
const trays = computed(() =>
  u1MaterialViews(props.materials, props.bindings, props.activeSpools),
)
</script>

<template>
  <div v-if="materials?.length || activeSpools?.length">
    <template v-if="historical">
      <h2>{{ heading }}</h2>
      <p>Materiais indisponíveis: os dados estão desatualizados.</p>
    </template>
    <section v-else-if="isU1Model(model)" :aria-label="heading">
      <h2>{{ heading }}</h2>
      <ul class="u1-materials">
        <li v-for="tray in trays" :key="tray.key">
          <FarmSlot
            :label="tray.label"
            :material="tray.material"
            :color="tray.color"
            :color-name="tray.color && `Cor ${tray.color}`"
            :printer-percent="tray.printerPercent"
            :spoolman-percent="tray.spoolmanPercent"
            :spoolman-remaining-weight="tray.spoolmanRemainingWeight"
            :spoolman-initial-weight="tray.spoolmanInitialWeight"
            :active="tray.active"
            :low="tray.low"
          >
            <template v-if="tray.active" #state
              ><strong>Bandeja ativa</strong></template
            >
          </FarmSlot>
          <p>
            {{ tray.linked ? 'Bobina vinculada' : 'Nenhuma bobina vinculada' }}
          </p>
          <p>{{ tray.rfid ? `RFID: ${tray.rfid}` : 'RFID desconhecido' }}</p>
          <p v-if="tray.sku">SKU: {{ tray.sku }}</p>
        </li>
      </ul>
    </section>
    <FarmMaterials
      v-else
      :materials="materials"
      :bindings="bindings"
      :active-spools="activeSpools"
      :heading="heading"
      :heading-level="2"
    />
  </div>
</template>

<style scoped>
.u1-materials {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 13rem), 1fr));
  gap: var(--ops-space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
</style>
