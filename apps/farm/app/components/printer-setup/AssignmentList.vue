<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
-->
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  choiceLabel,
  hasChoice,
} from '../../utils/orca-printer-identity/choices'
import {
  KOBRA_X_DEVICE_CAPABILITIES,
  isKobraXAssignment,
} from '../../utils/kobralink-onboarding.ts'
import AssignmentGrouping from '../printers/AssignmentGrouping.vue'
import EmptyState from '../ui/EmptyState.vue'
import Skeleton from '../ui/Skeleton.vue'
import MachineProfile from '../machine-profile/MachineProfile.vue'
import PrinterIdentity from '../printer-identity/PrinterIdentity.vue'
import {
  liveConnectionLabel,
  livePrinterStateText,
} from '../../utils/printer-setup-live.ts'
import { usePrinterSetup } from '../../utils/printer-setup-state.ts'
import { usePrinterSetupActions } from '../../utils/printer-setup-actions.ts'

const {
  farmId,
  printers,
  nextPrinter,
  canManage,
  pending,
  kobraDisplayLabels,
  liveObservations,
} = usePrinterSetup()
const { selectRevocation, run, loadAssignments } = usePrinterSetupActions()
const setup = usePrinterSetup()
const connectionLabel = (id: string) => liveConnectionLabel(setup, id)
const stateText = (id: string) => livePrinterStateText(setup, id)
const selectedAssignment = ref('')
const choices = computed(() =>
  printers.value.map((printer) => ({
    id: printer.assignmentId,
    name: printer.displayName?.trim() || printer.printerKey,
    detail: `${printer.printerKey} · ${printer.agentId}`,
  })),
)
const visiblePrinters = computed(() => {
  const selected = selectedAssignment.value
  return selected &&
    printers.value.some((printer) => printer.assignmentId === selected)
    ? printers.value.filter((printer) => printer.assignmentId === selected)
    : printers.value
})
watch(farmId, () => {
  selectedAssignment.value = ''
})
watch(choices, (items) => {
  if (
    selectedAssignment.value &&
    !items.some((item) => item.id === selectedAssignment.value)
  )
    selectedAssignment.value = ''
})
</script>

<template>
  <section v-if="farmId" aria-labelledby="assignment-heading">
    <h2 id="assignment-heading">Atribuições</h2>
    <div v-if="pending && !printers.length" class="loading" aria-busy="true">
      <p role="status">Carregando as atribuições…</p>
      <Skeleton /><Skeleton /><Skeleton />
    </div>
    <EmptyState
      :level="3"
      v-else-if="!printers.length"
      title="Nenhuma atribuição nesta página."
      :description="
        canManage
          ? 'Descubra uma impressora ou registre uma atribuição nesta página.'
          : 'Peça a um proprietário ou administrador para atribuir uma impressora.'
      "
    >
      <NuxtLink to="/connectors">Ver Connectors</NuxtLink>
    </EmptyState>
    <div
      v-if="printers.length"
      class="configuration-scroll"
      role="region"
      aria-label="Tabela de configuração das impressoras"
      tabindex="0"
    >
      <table class="configuration-table">
        <caption>
          Configuração das impressoras
        </caption>
        <thead>
          <tr>
            <th scope="col">Impressora</th>
            <th scope="col">Grupo</th>
            <th scope="col">Local</th>
            <th scope="col">Connector</th>
            <th scope="col">Atribuição</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="printer in printers" :key="printer.assignmentId">
            <th scope="row">
              <a
                :href="`/impressoras/${encodeURIComponent(printer.printerKey)}`"
                >{{ printer.displayName || printer.printerKey }}</a
              >
            </th>
            <td>{{ printer.groupName || 'Não informado' }}</td>
            <td>{{ printer.location || 'Não informado' }}</td>
            <td>{{ printer.agentId }}</td>
            <td>{{ printer.status === 'active' ? 'Ativa' : 'Revogada' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <h3 v-if="printers.length">Gerenciar atribuições</h3>
    <div v-if="hasChoice(choices)">
      <label for="assignment-selection"
        >Selecionar atribuição para gerenciar</label
      >
      <select id="assignment-selection" v-model="selectedAssignment">
        <option value="">Todas as atribuições desta página</option>
        <option v-for="choice in choices" :key="choice.id" :value="choice.id">
          {{ choiceLabel(choices, choice) }}
        </option>
      </select>
    </div>
    <ul>
      <li v-for="printer in visiblePrinters" :key="printer.assignmentId">
        <PrinterIdentity
          :configured-label="printer.displayName || printer.printerKey"
          :connection-label="connectionLabel(printer.assignmentId)"
          :state-label="stateText(printer.assignmentId)"
          :identity="liveObservations[printer.assignmentId]?.state.identity"
          :firmware="liveObservations[printer.assignmentId]?.state.firmware"
        />
        <dl>
          <dt>Chave exata</dt>
          <dd class="exact-key">{{ printer.printerKey }}</dd>
          <template v-if="kobraDisplayLabels[printer.printerKey]">
            <dt>Apelido local nesta sessão</dt>
            <dd class="exact-key">
              {{ kobraDisplayLabels[printer.printerKey] }}
            </dd>
          </template>
          <dt>Connector</dt>
          <dd>{{ printer.agentId }}</dd>
          <dt>Estado da atribuição</dt>
          <dd>
            {{
              printer.status === 'revoked'
                ? 'Revogada permanentemente'
                : 'Ativa'
            }}
          </dd>
          <dt>Autorização atual do Connector</dt>
          <dd>
            {{
              printer.connectorStatus === 'approved'
                ? 'Aprovado'
                : printer.connectorStatus === 'revoked'
                  ? 'Revogado, uso indisponível'
                  : 'Pendente, uso indisponível'
            }}
          </dd>
          <template
            v-if="
              isKobraXAssignment(printer) ||
              printer.printerKey.startsWith('moonraker-')
            "
          >
            <dt>Modelo e qualificação</dt>
            <dd>
              {{
                printer.printerKey.startsWith('moonraker-')
                  ? 'Klipper / Moonraker'
                  : 'Anycubic Kobra X'
              }}
              (qualificação provisória; firmware não qualificado — somente
              leitura)
            </dd>
            <dt>Conexão direta WebRTC</dt>
            <dd>{{ connectionLabel(printer.assignmentId) }}</dd>
            <dt>Último estado informado via WebRTC</dt>
            <dd>
              {{ stateText(printer.assignmentId) }}
              <template
                v-if="
                  liveObservations[printer.assignmentId]?.state.state ===
                    'printing' &&
                  liveObservations[printer.assignmentId]?.state.progress !==
                    undefined
                "
              >
                ({{
                  Math.round(
                    liveObservations[printer.assignmentId]!.state.progress! *
                      100,
                  )
                }}%)
              </template>
              <span
                v-if="
                  liveObservations[printer.assignmentId]?.state.progress ===
                  undefined
                "
                >Progresso indisponível.</span
              >
            </dd>
          </template>
        </dl>
        <div
          v-if="isKobraXAssignment(printer)"
          class="capability-box"
          role="region"
          :aria-labelledby="'kobra-cap-' + printer.assignmentId"
        >
          <h3 :id="'kobra-cap-' + printer.assignmentId">
            Capacidades admitidas por dispositivo ({{ printer.printerKey }})
          </h3>
          <dl>
            <div v-for="cap in KOBRA_X_DEVICE_CAPABILITIES" :key="cap.id">
              <dt>{{ cap.label }}</dt>
              <dd>{{ cap.statusText }} — {{ cap.reason }}</dd>
            </div>
          </dl>
        </div>
        <AssignmentGrouping
          :key="farmId + ':' + printer.assignmentId"
          :printer="printer"
        />
        <MachineProfile
          v-if="printer.status === 'active'"
          :key="'profile:' + farmId + ':' + printer.assignmentId"
          :farm-id="farmId"
          :assignment-id="printer.assignmentId"
          :label="printer.displayName || printer.printerKey"
          :can-manage="canManage"
        />
        <button
          v-if="canManage && printer.status === 'active'"
          type="button"
          :disabled="pending"
          @click="selectRevocation(printer)"
        >
          Revogar atribuição de {{ printer.printerKey }}
        </button>
      </li>
    </ul>
    <button
      v-if="nextPrinter"
      type="button"
      :disabled="pending"
      @click="
        run((signal, current) => loadAssignments(signal, current, nextPrinter))
      "
    >
      Próximas atribuições
    </button>
    <p v-if="!canManage">
      Somente proprietários e administradores podem cadastrar, adicionar uma
      Klipper / Moonraker, Anycubic Kobra X ou revogar atribuições.
    </p>
  </section>
</template>

<style scoped src="./printer-setup.css"></style>

<style scoped>
.configuration-scroll {
  overflow-x: auto;
  max-width: 100%;
}
.configuration-table {
  width: 100%;
  border-collapse: collapse;
  color: var(--ops-text);
  background: var(--ops-panel);
  text-align: start;
}
.configuration-table caption {
  text-align: start;
  font-weight: 600;
  padding: var(--ops-space-2);
}
.configuration-table th,
.configuration-table td {
  border-bottom: 1px solid var(--ops-border);
  padding: var(--ops-space-2);
  text-align: start;
  overflow-wrap: anywhere;
}
</style>
