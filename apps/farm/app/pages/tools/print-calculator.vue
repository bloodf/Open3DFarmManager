<script setup lang="ts">
import { computed, reactive } from 'vue'
import PageHeader from '../../components/ui/PageHeader.vue'
import { calculate } from '../../utils/print-calculator/cost'

const values = reactive({
  grams: 20,
  pricePerKg: 130,
  printMinutes: 120,
  units: 1,
  watts: 120,
  energy: 0.95,
  printerCost: 3000,
  lifetime: 4000,
  maintenance: 0.3,
  failure: 5,
  prep: 5,
  post: 10,
  labor: 25,
  packaging: 1.5,
  fee: 0,
  fixed: 0,
  tax: 0,
  markup: 100,
  quantity: 1,
})
const fields = [
  ['grams', 'Filamento por impressão (g)'],
  ['pricePerKg', 'Preço do filamento (R$/kg)'],
  ['printMinutes', 'Tempo de impressão (min)'],
  ['units', 'Peças por impressão'],
  ['watts', 'Potência média (W)'],
  ['energy', 'Energia (R$/kWh)'],
  ['printerCost', 'Preço da impressora (R$)'],
  ['lifetime', 'Vida útil (horas)'],
  ['maintenance', 'Manutenção (R$/hora)'],
  ['failure', 'Falhas (%)'],
  ['prep', 'Preparação (min)'],
  ['post', 'Acabamento (min)'],
  ['labor', 'Mão de obra (R$/hora)'],
  ['packaging', 'Embalagem por peça (R$)'],
  ['fee', 'Taxa de venda (%)'],
  ['fixed', 'Taxa fixa por peça (R$)'],
  ['tax', 'Imposto (%)'],
  ['markup', 'Acréscimo sobre o custo (%)'],
  ['quantity', 'Quantidade do lote'],
] as const
const valid = computed(
  () =>
    Object.values(values).every((v) => Number.isFinite(v) && v >= 0) &&
    Number.isInteger(values.units) &&
    values.units >= 1 &&
    Number.isInteger(values.quantity) &&
    values.quantity >= 1,
)
const result = computed(() =>
  valid.value
    ? calculate({
        materials: [
          {
            name: 'Filamento',
            grams: values.grams,
            pricePerKg: values.pricePerKg,
          },
        ],
        printMinutes: values.printMinutes,
        unitsPerPrint: values.units,
        printerWatts: values.watts,
        kwhPrice: values.energy,
        printerCost: values.printerCost,
        lifetimeHours: values.lifetime,
        maintenancePerHour: values.maintenance,
        failurePct: values.failure,
        prepMinutes: values.prep,
        postMinutes: values.post,
        laborPerHour: values.labor,
        packaging: values.packaging,
        taxPct: values.tax,
        pricing: { mode: 'markup', pct: values.markup },
        channel: {
          id: 'local',
          name: 'Local',
          feePct: values.fee,
          feeFixed: values.fixed,
        },
      })
    : null,
)
const money = (n: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    n,
  )
</script>

<template>
  <main class="calculator">
    <PageHeader
      title="Calculadora de custo de impressão"
      description="Faça uma estimativa local em reais. Os valores não são salvos."
    />
    <form class="fields" @submit.prevent>
      <label v-for="field in fields" :key="field[0]">
        <span>{{ field[1] }}</span>
        <input
          v-model.number="values[field[0]]"
          type="number"
          min="0"
          :step="field[0] === 'units' || field[0] === 'quantity' ? 1 : 'any'"
          required
        />
      </label>
    </form>
    <section aria-live="polite">
      <h2>Estimativa</h2>
      <p v-if="!result" role="alert">
        Informe valores não negativos e quantidades inteiras maiores que zero.
      </p>
      <template v-else>
        <p>
          Os valores são calculados sem arredondamento intermediário e exibidos
          com duas casas decimais.
        </p>
        <ul>
          <li v-for="line in result.lines" :key="line.id">
            {{ line.label }}: {{ money(line.value) }} por peça
          </li>
        </ul>
        <p>Custo por peça: {{ money(result.unitCost) }}</p>
        <p>Custo do lote: {{ money(result.unitCost * values.quantity) }}</p>
        <p v-if="result.price !== null">
          Preço sugerido por peça: {{ money(result.price) }}
        </p>
        <p v-else role="alert">{{ result.problem }}</p>
      </template>
    </section>
  </main>
</template>

<style scoped>
.calculator {
  display: grid;
  gap: var(--ops-space-4);
}
.fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
  gap: var(--ops-space-3);
}
label {
  display: grid;
  gap: var(--ops-space-1);
}
input {
  width: 100%;
  min-width: 0;
}
</style>
