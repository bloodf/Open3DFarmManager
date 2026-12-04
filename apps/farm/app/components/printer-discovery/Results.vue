<script setup lang="ts">
// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import type { DiscoveryResult } from '../../../../../packages/farm-protocol/src/configuration-discovery.ts'
import { discoveryIdentity } from '../../utils/orca-discovery-results/identity.ts'
import { discoveryVendorLabel } from '../../utils/printer-discovery-view.ts'
type Printer = Extract<DiscoveryResult, { ok: true }>['printers'][number]
defineProps<{ printers: Printer[] }>()
defineEmits<{ select: [printer: Printer] }>()
</script>

<template>
  <ul v-if="printers.length">
    <li v-for="(printer, index) in printers" :key="index">
      <span class="printer-identity">
        <strong :title="discoveryIdentity(printer).name"
          >{{ discoveryVendorLabel(printer.vendor)
          }}<template v-if="printer.name || printer.model">
            · {{ discoveryIdentity(printer).name }}</template
          ></strong
        >
        <span>{{ discoveryIdentity(printer).address }}</span>
      </span>
      <span v-if="discoveryIdentity(printer).unavailable">
        Configuração local do Connector necessária para acompanhar o status.
      </span>
      <button
        type="button"
        :aria-label="discoveryIdentity(printer).action"
        @click="$emit('select', printer)"
      >
        Selecionar
      </button>
    </li>
  </ul>
</template>

<style scoped>
.printer-identity {
  display: grid;
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
