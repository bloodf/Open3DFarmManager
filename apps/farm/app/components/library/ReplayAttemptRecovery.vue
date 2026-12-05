<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import type {
  ReplayAttemptRef,
  ReplayRecoveryReply,
} from '../../../../../packages/farm-protocol/src/replay-recovery.ts'
import Button from '../ui/Button.vue'
import { formatDateTime } from '../../utils/ui-format.ts'

// Parent supplies only correlated replies and durably committed receipts. These
// presentation flags do not prove authority, identity, freshness or permission.
const props = defineProps<{
  attempt: Readonly<ReplayAttemptRef>
  context: Readonly<{
    printer: string
    file: string
    version: string
    plate: number
  }>
  state:
    | { kind: 'idle' | 'loading' | 'refused' | 'error' }
    | { kind: 'reply'; reply: ReplayRecoveryReply }
  readAvailable: boolean
  inspectionEligible: boolean
  busy: boolean
}>()
const emit = defineEmits<{
  read: [attempt: Readonly<ReplayAttemptRef>]
  inspect: [
    intent: {
      attempt: Readonly<ReplayAttemptRef>
      declaration: 'printer-checked'
    },
  ]
  cancel: []
}>()
const checked = ref(false)
const declarationId = useId()
const reply = computed(() =>
  props.state.kind === 'reply' ? props.state.reply : null,
)
const evidence = computed(() => {
  const value = reply.value
  return value?.t === 'control.recovery-result' &&
    value.result.status === 'evidence'
    ? value.result.evidence
    : null
})
const receipt = computed(() => {
  const value = reply.value
  if (
    value?.t === 'control.recovery-inspection-result' &&
    value.result.status === 'recorded'
  )
    return value.result.receipt
  return value?.t === 'control.recovery-result' &&
    value.result.status === 'evidence'
    ? value.result.inspection
    : null
})
const pending = computed(() => props.busy || props.state.kind === 'loading')
const unavailable = computed(
  () =>
    props.state.kind === 'refused' ||
    reply.value?.result.status === 'unavailable',
)
function read() {
  if (!pending.value && props.readAvailable) emit('read', props.attempt)
}
function inspect() {
  if (
    !pending.value &&
    !unavailable.value &&
    props.inspectionEligible &&
    checked.value &&
    !receipt.value
  )
    emit('inspect', { attempt: props.attempt, declaration: 'printer-checked' })
}
</script>

<template>
  <section aria-label="Verificação da tentativa original" :aria-busy="pending">
    <div class="original" role="note">
      <h3>Resultado original desconhecido</h3>
      <p>
        Não foi possível confirmar o resultado do comando original. Esse
        registro permanece desconhecido, mesmo após uma consulta ou inspeção.
      </p>
    </div>
    <details>
      <summary>Contexto da tentativa original</summary>
      <dl>
        <dt>Impressora</dt>
        <dd>{{ context.printer }}</dd>
        <dt>Arquivo</dt>
        <dd>{{ context.file }}</dd>
        <dt>Versão</dt>
        <dd>{{ context.version }}</dd>
        <dt>Placa</dt>
        <dd>{{ context.plate }}</dd>
      </dl>
      <p>
        A consulta se refere à mesma tentativa neste navegador e nesta origem.
      </p>
    </details>
    <div role="status" aria-live="polite">
      <p v-if="state.kind === 'idle'">Nenhuma consulta realizada.</p>
      <p v-if="pending">Verificação em andamento…</p>
      <p v-if="unavailable">
        Verificação indisponível ou recusada. O resultado original continua
        desconhecido.
      </p>
      <section v-if="evidence" aria-label="Evidência consultada">
        <h3>Evidência consultada</h3>
        <p v-if="evidence.outcome === 'not-sent'">
          O registro consultado informa que o comando não foi enviado.
        </p>
        <p v-else-if="evidence.outcome === 'applied'">
          O registro consultado informa que o comando foi aplicado. Isso não
          confirma o resultado da impressão.
        </p>
        <p v-else>
          O registro consultado também informa resultado desconhecido.
        </p>
      </section>
      <section v-if="receipt" aria-label="Comprovante de inspeção registrada">
        <h3>Inspeção registrada</h3>
        <p>
          Conferência da impressora registrada em
          {{ formatDateTime(receipt.inspected_at) ?? 'Não informado' }}.
        </p>
        <p>
          O comprovante registra a inspeção e a liberação do bloqueio. Ele não
          autoriza um novo envio nem confirma que a impressão começou ou
          terminou.
        </p>
      </section>
    </div>
    <p v-if="state.kind === 'error'" role="alert">
      Não foi possível concluir a verificação. O resultado original continua
      desconhecido.
    </p>
    <Button :disabled="pending || !readAvailable" @click="read"
      >Consultar registro da tentativa</Button
    >
    <fieldset
      v-if="inspectionEligible && !receipt"
      :disabled="pending || unavailable"
    >
      <legend>Registrar inspeção da impressora</legend>
      <input :id="declarationId" v-model="checked" type="checkbox" />
      <label :for="declarationId"
        >Declaro que conferi a impressora pessoalmente.</label
      >
      <p>
        Esta declaração será enviada para validação e registro. O resultado
        original não será alterado.
      </p>
      <Button :disabled="pending || unavailable || !checked" @click="inspect"
        >Solicitar registro da inspeção</Button
      >
    </fieldset>
    <Button @click="emit('cancel')">Cancelar verificação</Button>
  </section>
</template>

<style scoped>
section,
dl,
dd {
  min-inline-size: 0;
  overflow-wrap: anywhere;
}
h3 {
  font-size: var(--ops-text-body);
}
.original {
  border-inline-start: 3px solid var(--ops-attention);
  padding-inline-start: var(--ops-space-3);
}
fieldset {
  min-inline-size: 0;
  margin-block: var(--ops-space-3);
}
label {
  display: inline-block;
  padding: var(--ops-space-3) var(--ops-space-2);
}
button {
  margin-block: var(--ops-space-2);
  margin-inline-end: var(--ops-space-2);
}
</style>
