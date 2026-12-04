<script setup lang="ts">
// SPDX-License-Identifier: AGPL-3.0-or-later AND MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import { computed } from 'vue'
import { discoveryRequirements } from '../../utils/orca-discovery-selection/requirements.ts'
import DiscoveryResults from '../printer-discovery/Results.vue'
import { usePrinterSetup } from '../../utils/printer-setup-state.ts'
import { usePrinterSetupActions } from '../../utils/printer-setup-actions.ts'

const {
  discoveryPrinters,
  discoveryMessage,
  discoveryBusy,
  probeHost,
  kobraBootstrap,
  kobraKeyState,
  selectedKobraKey,
  kobraBusy,
} = usePrinterSetup()
const requirements = computed(() =>
  discoveryRequirements(
    kobraKeyState.value.kind,
    !!selectedKobraKey.value,
    kobraBootstrap.value.kind,
  ),
)
const { searchPrinters, selectDiscovery } = usePrinterSetupActions()
</script>

<template>
  <div v-if="requirements.length">
    <p>Para procurar impressoras:</p>
    <ul>
      <li v-for="requirement in requirements" :key="requirement">
        {{ requirement }}
      </li>
    </ul>
  </div>
  <button
    type="button"
    :disabled="discoveryBusy || kobraBusy || kobraBootstrap.kind !== 'ready'"
    @click="searchPrinters()"
  >
    Procurar impressoras
  </button>
  <label for="probe-host">Endereço IPv4 da impressora</label>
  <input
    id="probe-host"
    v-model="probeHost"
    placeholder="192.168.1.50"
    :disabled="discoveryBusy"
  />
  <button
    type="button"
    :disabled="
      discoveryBusy ||
      kobraBusy ||
      kobraBootstrap.kind !== 'ready' ||
      !probeHost.trim()
    "
    @click="searchPrinters(probeHost.trim())"
  >
    Identificar
  </button>
  <p role="status" aria-live="polite">{{ discoveryMessage }}</p>
  <p v-if="discoveryPrinters.length">
    A descoberta não confirma conexão nem autorização. Selecione uma impressora
    para preencher a configuração.
  </p>
  <DiscoveryResults :printers="discoveryPrinters" @select="selectDiscovery" />
</template>

<style scoped src="./printer-setup.css"></style>
