<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { formatWeight } from '../utils/ui-format.ts'
import FarmSpool from './spool-art/FarmSpool.vue'
import { resolveSpoolLevel, spoolLevelLabel } from '../utils/spool-level.ts'
import { computed, ref } from 'vue'
import { spoolMatches, stockState } from '../utils/orca-stock-browser/stock.ts'
import {
  spoolInventoryStale,
  type FarmRow,
  type FarmSpoolObservation,
} from '../utils/farm-view.ts'

// Read-only Spoolman mirror received over the browser-to-Connector channel.
const props = defineProps<{
  items: readonly FarmSpoolObservation[]
  now: { wall: number; mono: number }
  connected: boolean
  rows: readonly FarmRow[]
}>()
const query = ref('')
const material = ref('')
const materials = computed(() =>
  [
    ...new Set(
      props.items.flatMap((item) =>
        !spoolInventoryStale(item, props.now)
          ? (item.inventory?.spools ?? [])
              .map((spool) => spool.material)
              .filter((value): value is string => !!value)
          : [],
      ),
    ),
  ].sort((a, b) => a.localeCompare(b, 'pt-BR')),
)
const sections = computed(() =>
  props.items.map((item) => {
    const seconds = Math.floor((props.now.mono - item.received.mono) / 1000)
    const names = props.rows
      .filter((row) => row.assignment.agentId === item.agentId)
      .map((row) => row.assignment.printerKey)
    return {
      item,
      filtered: (item.inventory?.spools ?? []).filter(
        (spool) =>
          spoolMatches(spool, query.value) &&
          (!material.value || spool.material === material.value),
      ),
      label: names.length
        ? `Connector das impressoras ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` e mais ${names.length - 3}` : ''}`
        : 'Connector',
      stale: spoolInventoryStale(item, props.now),
      age:
        Number.isFinite(seconds) && seconds >= 0
          ? seconds >= 86_400
            ? 'Atualização recebida há mais de 24 h'
            : `Atualização recebida há ${seconds} s`
          : 'Horário de recebimento não confirmado',
    }
  }),
)
// Spoolman's own percentage first; grams alone (no initial weight in the
// summary) never become a level, so the reel stays full and marked unknown.
function spoolFraction(spool: {
  remainingGrams: number | null
  remainingPercent?: number
}) {
  const percent = spool.remainingPercent
  if (
    typeof percent === 'number' &&
    Number.isFinite(percent) &&
    percent >= 0 &&
    percent <= 100
  )
    return percent / 100
  const level = resolveSpoolLevel({
    spoolmanRemainingWeight: spool.remainingGrams,
  })
  return level.kind === 'known' ? level.fraction : null
}
// Spoolman can report a negative remaining weight after over-consumption;
// show it as reported instead of hiding it behind "Indisponível".
function grams(value: number | null) {
  const magnitude = formatWeight(value === null ? null : Math.abs(value))
  if (!magnitude) return 'Indisponível'
  return value !== null && value < 0 ? `-${magnitude}` : magnitude
}
</script>
<template>
  <section aria-labelledby="spools-heading" class="spools">
    <h2 id="spools-heading">Estoque de filamento</h2>
    <p>Somente leitura. Os dados vêm do Spoolman, pelo Connector.</p>
    <div
      v-if="
        materials.length ||
        sections.some(
          (section) => !section.stale && section.item.inventory?.spools.length,
        )
      "
      class="filters"
    >
      <label>Buscar bobinas <input v-model="query" type="search" /></label>
      <label
        >Material
        <select v-model="material">
          <option value="">Todos</option>
          <option v-for="option in materials" :key="option" :value="option">
            {{ option }}
          </option>
        </select></label
      >
    </div>
    <div role="status">
      <p v-if="!sections.length">
        {{
          connected
            ? 'Aguardando o estoque informado pelo Connector.'
            : 'Estoque indisponível sem conexão direta com o Connector.'
        }}
      </p>
    </div>
    <div v-for="section in sections" :key="section.item.agentId">
      <h3 class="opaque">{{ section.label }}</h3>
      <div role="status">
        <p v-if="!section.item.inventory">
          Estoque indisponível. O Connector não informou dados do Spoolman neste
          momento.
        </p>
        <p v-else>
          <strong v-if="section.stale">Desatualizado.</strong>
          {{ section.age }}.
        </p>
      </div>
      <template v-if="section.item.inventory && !section.stale">
        <p v-if="section.item.inventory.total === 0">
          Nenhuma bobina cadastrada no Spoolman.
        </p>
        <p v-else-if="!section.item.inventory.spools.length">
          Exibindo 0 de {{ section.item.inventory.total }} bobinas. O Connector
          não pôde enviar o detalhe. Consulte o Spoolman.
        </p>
        <p v-else-if="!section.filtered.length">
          Nenhuma bobina corresponde aos filtros no estoque recebido.
        </p>
        <div
          v-else
          class="scroll"
          tabindex="0"
          role="region"
          :aria-label="`Bobinas: ${section.label}`"
        >
          <table>
            <caption>
              Bobinas ({{
                section.filtered.length
              }}
              de
              {{
                section.item.inventory.total
              }})
            </caption>
            <thead>
              <tr>
                <th scope="col">Filamento</th>
                <th scope="col">Material</th>
                <th scope="col">Cor</th>
                <th scope="col">Restante</th>
                <th scope="col">Local</th>
                <th scope="col">Situação</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(spool, index) in section.filtered" :key="index">
                <th scope="row">{{ spool.name ?? 'Sem nome' }}</th>
                <td>{{ spool.material ?? 'Indisponível' }}</td>
                <td>
                  <!-- Kept out of the row header so its name stays the filament name. -->
                  <FarmSpool
                    role="img"
                    :aria-label="spoolLevelLabel(spoolFraction(spool))"
                    :color="spool.colorHex ? `#${spool.colorHex}` : null"
                    :fraction="spoolFraction(spool)"
                    :size="40"
                    class="cell-spool"
                  />
                  <template v-if="spool.colorHex">
                    #{{ spool.colorHex }}
                  </template>
                  <template v-else>Indisponível</template>
                </td>
                <td>{{ grams(spool.remainingGrams) }}</td>
                <td>{{ spool.location ?? 'Sem local' }}</td>
                <td>
                  {{ spool.archived ? 'Arquivada' : 'Ativa' }} ·
                  {{
                    stockState(spool.remainingGrams) === 'empty'
                      ? 'Vazia'
                      : stockState(spool.remainingGrams) === 'unknown'
                        ? 'Estoque desconhecido'
                        : 'Com filamento'
                  }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p
          v-if="
            section.item.inventory.spools.length > 0 &&
            section.item.inventory.total > section.item.inventory.spools.length
          "
        >
          Exibindo parte do estoque. Consulte o Spoolman para a lista completa.
        </p>
      </template>
    </div>
  </section>
</template>
<style scoped>
.spools {
  margin-bottom: 1.5rem;
}
.filters {
  display: flex;
  flex-wrap: wrap;
  gap: 1rem;
}
.filters label {
  display: grid;
  gap: 0.25rem;
}
.scroll {
  overflow-x: auto;
  max-width: 100%;
}
table {
  border-collapse: collapse;
  min-inline-size: max(100%, 36rem);
}
caption {
  text-align: left;
  font-weight: 600;
  padding-bottom: 0.5rem;
}
th,
td {
  border: 1px solid currentColor;
  padding: 0.4rem 0.6rem;
  text-align: left;
  overflow-wrap: anywhere;
}
.cell-spool {
  margin-inline-end: 0.4rem;
}
.opaque {
  overflow-wrap: anywhere;
}
</style>
