<script setup lang="ts">
import { computed, useId } from 'vue'
import type { SpoolSummary } from '../../../../../packages/farm-protocol/src/inventory.ts'
import { formatDateTime, formatWeight } from '../../utils/ui-format.ts'

const props = defineProps<{
  spool: SpoolSummary & { spoolId: number; archived: false }
  offerId: string
  observedAt: number
  canChoose: boolean
  disabledReason: string
}>()
const emit = defineEmits<{ choose: [offerId: string] }>()
const id = useId()
const reasonId = `${id}-reason`
const detailsId = `${id}-details`
const weight = computed(() => formatWeight(props.spool.remainingGrams))
const observed = computed(() => formatDateTime(props.observedAt))

function choose() {
  if (props.canChoose) emit('choose', props.offerId)
}
</script>

<template>
  <section class="rfid-offer" :aria-labelledby="`${id}-title`">
    <h4 :id="`${id}-title`">Possível correspondência por RFID</h4>
    <p :id="detailsId">
      Bobina #{{ spool.spoolId }} · {{ spool.name || 'Nome não informado' }}
      <template v-if="spool.material"> · {{ spool.material }}</template>
      <br />
      Quantidade informada no inventário: {{ weight ?? 'desconhecida' }}.
      <br />
      Observada em: {{ observed ?? 'data não informada' }}.
    </p>
    <p>A sugestão precisa ser confirmada antes de associar a bobina.</p>
    <button
      type="button"
      :disabled="!canChoose"
      :aria-describedby="canChoose ? detailsId : `${detailsId} ${reasonId}`"
      @click="choose"
    >
      Usar sugestão
    </button>
    <p v-if="!canChoose" :id="reasonId">
      {{ disabledReason || 'Sugestão indisponível no momento.' }}
    </p>
  </section>
</template>

<style scoped>
.rfid-offer {
  margin: 1rem 0;
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
