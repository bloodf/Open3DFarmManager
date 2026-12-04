<script setup lang="ts">
// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import {
  powerAvailabilityPresentation,
  powerPresentation,
} from '../../utils/orca-power-actions/status'

defineProps<{
  devices?: readonly {
    name: string
    status: 'on' | 'off' | 'unknown'
    locked: boolean
  }[]
  canCommand: boolean
  reason?: string
}>()

const emit = defineEmits<{
  toggle: [args: { device: string; on: boolean }, event: Event]
}>()
</script>

<template>
  <fieldset :disabled="!canCommand">
    <legend>Energia</legend>
    <p
      v-if="powerAvailabilityPresentation(canCommand, reason)"
      role="status"
      :data-state="powerAvailabilityPresentation(canCommand, reason)?.state"
    >
      {{ reason }}
    </p>
    <p v-if="!devices?.length">Nenhum dispositivo de energia disponível.</p>
    <ul v-else>
      <li v-for="device in devices" :key="device.name" class="power-row">
        <span class="power-row-label">{{ device.name }}</span>
        <span :data-state="powerPresentation(device.status).state">
          <span aria-hidden="true">{{
            device.status === 'unknown' ? '⚠' : '●'
          }}</span>
          {{ powerPresentation(device.status).label }}
        </span>
        <span v-if="device.locked">Bloqueado</span>
        <button
          v-else-if="powerPresentation(device.status).action"
          type="button"
          @click="
            emit(
              'toggle',
              { device: device.name, on: device.status === 'off' },
              $event,
            )
          "
        >
          {{ powerPresentation(device.status).action }} {{ device.name }}
        </button>
      </li>
    </ul>
  </fieldset>
</template>

<style scoped>
/* Adapted from OuiControlRow: label, observed value, and control share a row. */
.power-row {
  display: grid;
  grid-template-columns: minmax(84px, 1fr) minmax(0, auto) auto;
  align-items: center;
  gap: 0.5rem;
  min-height: 44px;
}
.power-row-label {
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
