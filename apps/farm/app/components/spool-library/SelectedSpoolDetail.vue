<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
// Adapted from ui/src/components/SpoolDetail.vue; upstream notices:
// third_party/orca-ports/spooler-detail-stats/{NOTICE,LICENSE}
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { z } from 'zod'
import Button from '../ui/Button.vue'
import ErrorState from '../ui/ErrorState.vue'
import SpoolArt from './SpoolArt.vue'
import {
  formatSpoolWeight,
  spoolDisplayTitle,
} from '../../utils/spool-library-format.ts'

const props = defineProps<{ farmId: string; spoolId: number }>()
const emit = defineEmits<{
  close: []
  availability: [id: number, available: boolean]
}>()
const grams = z
  .number()
  .finite()
  .nonnegative()
  .nullish()
  .transform((value) => value ?? undefined)
const responseSchema = z.object({
  item: z.object({
    id: z.number().int().positive(),
    archived: z.boolean(),
    registered: z.string(),
    used_weight: z.number().finite().nonnegative(),
    used_length: z.number().finite().nonnegative(),
    extra: z.record(z.string(), z.string()),
    remaining_weight: grams,
    initial_weight: grams,
    price: grams,
    location: z
      .string()
      .nullish()
      .transform((value) => value ?? undefined),
    filament: z.object({
      id: z.number().int().positive(),
      registered: z.string(),
      density: z.number().finite().positive(),
      diameter: z.number().finite().positive(),
      extra: z.record(z.string(), z.string()),
      name: z.string().optional(),
      material: z.string().optional(),
      weight: grams,
      price: grams,
      color_hex: z.string().optional(),
      multi_color_hexes: z.string().optional(),
      multi_color_direction: z.enum(['coaxial', 'longitudinal']).optional(),
    }),
  }),
})
type DetailSpool = z.infer<typeof responseSchema>['item']
const spool = ref<DetailSpool | null>(null)
const loading = ref(false)
const error = ref('')
const heading = ref<HTMLElement | null>(null)
let generation = 0
let controller: AbortController | undefined
// Source formula: spool price overrides filament price, and initial weight
// falls back to filament weight. Missing/zero original weight leaves price unknown.
const pricePerKg = computed(() => {
  const item = spool.value
  if (!item || item.archived) return null
  const raw = item.price ?? item.filament.price
  const original = item.initial_weight ?? item.filament.weight
  return typeof raw === 'number' && typeof original === 'number' && original > 0
    ? (raw / original) * 1000
    : null
})
const number = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 })
async function load() {
  controller?.abort()
  const request = ++generation
  const signal = (controller = new AbortController()).signal
  spool.value = null
  error.value = ''
  loading.value = true
  emit('availability', props.spoolId, false)
  try {
    const response = await $fetch<unknown>(
      `/api/farms/${encodeURIComponent(props.farmId)}/spool-library/spools/${props.spoolId}`,
      { retry: 0, timeout: 15_000, signal },
    )
    if (request !== generation || signal.aborted) return
    const parsed = responseSchema.safeParse(response)
    if (!parsed.success || parsed.data.item.id !== props.spoolId) {
      error.value = 'Os dados desta bobina estão indisponíveis.'
      return
    }
    spool.value = parsed.data.item
    emit('availability', props.spoolId, !parsed.data.item.archived)
  } catch {
    if (request !== generation || signal.aborted) return
    error.value = 'Não foi possível carregar os detalhes da bobina.'
  } finally {
    if (request === generation && !signal.aborted) loading.value = false
  }
}
watch(
  () => [props.farmId, props.spoolId],
  () => {
    void load()
  },
  { immediate: true, flush: 'sync' },
)
watch(heading, async (element) => {
  if (element) {
    await nextTick()
    element.focus?.()
  }
})
onBeforeUnmount(() => {
  generation++
  controller?.abort()
})
</script>

<template>
  <section
    id="selected-spool-detail"
    class="detail-panel"
    aria-labelledby="selected-spool-heading"
    :aria-busy="loading"
  >
    <header>
      <h2 id="selected-spool-heading" ref="heading" tabindex="-1">
        Detalhes da bobina #{{ spoolId }}
      </h2>
      <Button aria-label="Fechar detalhes da bobina" @click="emit('close')"
        >Fechar</Button
      >
    </header>
    <p v-if="loading" role="status">Carregando detalhes da bobina…</p>
    <ErrorState
      v-else-if="error"
      title="Detalhes indisponíveis"
      :description="error"
    >
      <Button @click="load">Tentar novamente</Button>
    </ErrorState>
    <template v-else-if="spool">
      <SpoolArt :spool="spool" :size="96" />
      <h3>{{ spoolDisplayTitle(spool) }}</h3>
      <p v-if="spool.archived" role="status">
        Bobina arquivada. Ações indisponíveis.
      </p>
      <dl>
        <div>
          <dt>Restante</dt>
          <dd>
            {{
              spool.remaining_weight == null
                ? 'Quantidade desconhecida'
                : formatSpoolWeight(spool.remaining_weight)
            }}
          </dd>
        </div>
        <div>
          <dt>Localização</dt>
          <dd>{{ spool.location || 'Não informada' }}</dd>
        </div>
        <div v-if="pricePerKg !== null">
          <dt>Preço por kg</dt>
          <dd>{{ number.format(pricePerKg) }} por kg (moeda não informada)</dd>
        </div>
      </dl>
      <p class="muted">
        Estatísticas de impressões indisponíveis: o histórico de uso desta
        bobina não foi fornecido.
      </p>
    </template>
  </section>
</template>

<style scoped>
.detail-panel {
  display: grid;
  gap: var(--space-3);
  min-width: 0;
  padding: var(--space-4);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface-raised);
}
header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
h2,
h3,
p,
dl,
dd {
  margin: 0;
}
dl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
  gap: var(--space-3);
}
dt,
.muted {
  color: var(--color-text-muted);
}
h2:focus-visible {
  outline: var(--focus-ring-width) solid var(--color-focus-ring);
  outline-offset: var(--focus-ring-offset);
}
</style>
