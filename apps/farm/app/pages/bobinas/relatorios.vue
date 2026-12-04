<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/stats.py.
import { ref, watch } from 'vue'
import {
  REPORT_PERIODS,
  loadConsumptionReport,
  type ConsumptionReport,
} from '../../utils/spool-reports-reference.ts'
import Button from '../../components/ui/Button.vue'
import EmptyState from '../../components/ui/EmptyState.vue'
import ErrorState from '../../components/ui/ErrorState.vue'
import Skeleton from '../../components/ui/Skeleton.vue'
import FeaturePanel from '../../components/spool-library/FeaturePanel.vue'
import FeatureTable from '../../components/spool-library/FeatureTable.vue'
import SpoolLibraryShell from '../../components/spool-library/SpoolLibraryShell.vue'
import {
  featureFetch,
  useSpoolFeaturePage,
} from '../../composables/useSpoolFeaturePage.ts'
import {
  formatGrams,
  formatMoney,
  formatStamp,
  GROUP_BY_OPTIONS,
  inventoryReportHref,
  usageReportHref,
} from '../../utils/spool-features-format.ts'

interface InventoryGroup {
  material: string | null
  location: string | null
  spools: number
  remainingGrams: number
  remainingValue: number | null
}
interface InventoryReport {
  currency: string
  generatedAt: number
  groups: InventoryGroup[]
  lowStock: unknown[]
}

const report = ref<InventoryReport | null>(null)

const period = ref('30')
const consumption = ref<ConsumptionReport>({ kind: 'unavailable' })

async function load(
  farmId: string,
  current: () => boolean,
  signal: AbortSignal,
) {
  report.value = null
  consumption.value = { kind: 'unavailable' }
  const selectedPeriod = period.value
  await Promise.all([
    (async () => {
      const inventory = await featureFetch<InventoryReport>(
        farmId,
        'reports/inventory',
        { signal },
      )
      if (current()) report.value = inventory
    })(),
    loadConsumptionReport({
      fetchUsage: () =>
        featureFetch<unknown>(farmId, 'usage', {
          signal,
          query: { limit: 1000 },
        }),
      current,
      publish: (value) => {
        consumption.value = value
      },
      period: selectedPeriod,
      now: Date.now(),
    }),
  ])
}

const page = useSpoolFeaturePage(load)
const {
  farms,
  farmId,
  loadingFarm,
  farmLoadError,
  signInRequired,
  noFarm,
  loading,
  error,
  statusMessage,
  selectFarm,
} = page

watch(period, () => {
  void page.reload()
})
watch(
  farmId,
  () => {
    report.value = null
    consumption.value = { kind: 'unavailable' }
  },
  { flush: 'sync' },
)

const columns = [
  { id: 'material', label: 'Material' },
  { id: 'location', label: 'Localização' },
  { id: 'spools', label: 'Bobinas' },
  { id: 'grams', label: 'Restante' },
  { id: 'value', label: 'Valor restante' },
]
</script>

<template>
  <SpoolLibraryShell
    section="reports"
    title="Relatórios de bobinas"
    description="Baixe relatórios de inventário e de uso em CSV e confira o inventário atual."
    :farms="farms"
    :farm-id="farmId"
    :loading="loadingFarm"
    :load-error="farmLoadError"
    :sign-in-required="signInRequired"
    :no-farm="noFarm"
    :status-message="statusMessage"
    @retry="page.retry"
    @select-farm="selectFarm"
  >
    <FeaturePanel
      title="Downloads"
      description="Arquivos CSV gerados na hora com os dados atuais da farm."
    >
      <ul class="downloads" aria-label="Relatórios em CSV">
        <li>
          <a
            class="feature-link"
            :href="inventoryReportHref(farmId, 'groups')"
            download
          >
            Inventário (CSV)
          </a>
        </li>
        <li>
          <a
            class="feature-link"
            :href="inventoryReportHref(farmId, 'low-stock')"
            download
          >
            Estoque baixo (CSV)
          </a>
        </li>
        <li v-for="option in GROUP_BY_OPTIONS" :key="option.value">
          <a
            class="feature-link"
            :href="usageReportHref(farmId, option.value)"
            download
          >
            Uso {{ option.label.toLowerCase() }} (CSV)
          </a>
        </li>
      </ul>
    </FeaturePanel>

    <FeaturePanel
      title="Consumo registrado"
      description="Somente leitura. Totais calculados a partir dos registros autorizados desta farm."
    >
      <label for="consumption-period">Período do consumo</label>
      <select id="consumption-period" v-model="period">
        <option
          v-for="option in REPORT_PERIODS"
          :key="option.value"
          :value="option.value"
        >
          {{ option.label }}
        </option>
      </select>
      <p v-if="loading" role="status">Carregando consumo…</p>
      <p v-else-if="consumption.kind === 'unavailable'" role="status">
        Consumo não informado. Os registros estão indisponíveis, inválidos ou
        incompletos.
      </p>
      <template v-else>
        <p>
          Período:
          {{
            consumption.start === 0
              ? 'Início do histórico'
              : formatStamp(consumption.start)
          }}
          até {{ formatStamp(consumption.end) }}.
        </p>
        <p>Total no período: {{ formatGrams(consumption.grams) }}.</p>
        <p>
          Taxa média nas últimas quatro semanas, ajustada à idade do histórico,
          com mínimo de uma semana. Semanas e ano seguem o fuso local deste
          navegador.
        </p>
        <p v-if="!consumption.rates.length">
          Nenhum consumo registrado nas últimas quatro semanas.
        </p>
        <ul v-else aria-label="Taxas semanais por bobina">
          <li v-for="rate in consumption.rates" :key="rate.spoolId">
            Bobina {{ rate.spoolId }}: {{ formatGrams(rate.grams) }}/semana
          </li>
        </ul>
        <FeatureTable
          caption="Totais semanais registrados, independentes do período selecionado"
          :columns="[
            { id: 'start', label: 'Início da semana' },
            { id: 'end', label: 'Fim da semana (exclusivo)' },
            { id: 'grams', label: 'Consumo (g)' },
          ]"
        >
          <tr v-for="week in consumption.weeks" :key="week.start">
            <td>{{ formatStamp(week.start) }}</td>
            <td>{{ formatStamp(week.end) }}</td>
            <td>{{ formatGrams(week.grams) }}</td>
          </tr>
        </FeatureTable>
      </template>
    </FeaturePanel>

    <div v-if="loading" aria-busy="true">
      <p role="status">Carregando inventário…</p>
      <Skeleton />
    </div>
    <ErrorState
      v-else-if="error"
      title="Não foi possível carregar o inventário"
      :description="error"
    >
      <Button @click="page.reload">Tentar novamente</Button>
    </ErrorState>
    <FeaturePanel
      v-else-if="report"
      title="Inventário atual"
      :description="`Gerado em ${formatStamp(report.generatedAt)}.`"
    >
      <EmptyState
        v-if="!report.groups.length"
        title="Inventário vazio"
        description="Nenhuma bobina ativa cadastrada nesta farm."
      />
      <FeatureTable
        v-else
        caption="Inventário por material e localização"
        :columns="columns"
      >
        <tr v-for="(group, index) in report.groups" :key="index">
          <td>{{ group.material ?? '—' }}</td>
          <td>{{ group.location ?? '—' }}</td>
          <td>{{ group.spools }}</td>
          <td>{{ formatGrams(group.remainingGrams) }}</td>
          <td>{{ formatMoney(group.remainingValue, report.currency) }}</td>
        </tr>
      </FeatureTable>
    </FeaturePanel>
  </SpoolLibraryShell>
</template>

<style scoped>
.downloads {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
</style>
