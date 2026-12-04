<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
-->
<script setup lang="ts">
import { computed } from 'vue'
import { printerIdentityView } from '../../utils/printer-identity-view'
import {
  firmwareView,
  type FirmwareStatus,
} from '../../utils/farm-firmware-view'
import type { ObservedPrinterIdentity } from '../../utils/compatibility/match'

const props = defineProps<{
  configuredLabel?: string
  connectionLabel?: string
  stateLabel?: string
  identity?: ObservedPrinterIdentity | null
  firmware?: FirmwareStatus
}>()
const view = computed(() => printerIdentityView(props.identity))
const firmware = computed(() =>
  firmwareView(props.firmware, props.identity?.firmware),
)
</script>

<template>
  <div>
    <p v-if="configuredLabel">Nome configurado: {{ configuredLabel }}</p>
    <p v-if="connectionLabel">{{ connectionLabel }}</p>
    <p v-if="stateLabel">Último estado informado: {{ stateLabel }}</p>
    <p v-if="identity?.vendor?.trim()">
      Fabricante informado: {{ identity.vendor.trim() }}
    </p>
    <p :title="view.model">Modelo informado: {{ view.model }}</p>
    <p>Firmware: {{ firmware.current }}</p>
    <p v-if="firmware.updateAvailable">
      Atualização disponível<span v-if="firmware.latest"
        >: {{ firmware.latest }}</span
      >
    </p>
    <ul v-if="firmware.components.length">
      <li v-for="component in firmware.components" :key="component.name">
        {{ component.name }}: {{ component.current
        }}<span v-if="component.latest">
          (mais recente: {{ component.latest }})</span
        >
      </li>
    </ul>
    <p>Atualizações são feitas na impressora, não pelo OpenFarm.</p>
    <template v-if="view.compatibility">
      <NuxtLink :to="view.compatibility.href"
        >Compatibilidade: {{ view.compatibility.label }}</NuxtLink
      >
      <ul>
        <li v-for="status in view.compatibility.statuses" :key="status.label">
          {{ status.label }}: {{ status.value }}
        </li>
      </ul>
    </template>
    <p v-else>Compatibilidade: não identificado</p>
  </div>
</template>
