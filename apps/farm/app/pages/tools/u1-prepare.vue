<!-- SPDX-License-Identifier: GPL-3.0-only -->
<!-- Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee -->
<script setup lang="ts">
import { ref, onBeforeUnmount } from 'vue'
import Button from '../../components/ui/Button.vue'
import {
  createU1PreparationWorkflow,
  type PreparationPolicy,
  type PreparationReview,
  type PreparationSelection,
} from '../../utils/u1-file-preparation-workflow.ts'
const workflow = createU1PreparationWorkflow()
const input = ref<{ name: string; bytes: Uint8Array } | null>(null)
const policies = ref<PreparationPolicy[]>([])
const purifier = ref<PreparationSelection['purifier']>('unchanged')
const review = ref<PreparationReview>()
const confirmed = ref(false)
const busy = ref(false)
const status = ref('')
let readIdentity = 0
const choices: { key: PreparationPolicy; label: string }[] = [
  { key: 'chamberWait', label: 'Inserir espera da câmara após M190' },
  { key: 'wholeBedMesh', label: 'Usar malha de toda a placa' },
  { key: 'byObjectLiftFix', label: 'Corrigir elevação na troca por objeto' },
  { key: 'realTotalLayers', label: 'Atualizar total de camadas' },
  { key: 'fanOffProbing', label: 'Desligar ventoinha durante sondagem' },
]
function invalidate() {
  workflow.invalidate()
  review.value = undefined
  confirmed.value = false
  status.value = ''
}
async function selectFile(event: Event) {
  invalidate()
  const identity = ++readIdentity
  input.value = null
  const target = event.target
  const file =
    target instanceof HTMLInputElement ? target.files?.[0] : undefined
  if (!file) {
    busy.value = false
    return
  }
  if (file.size > 2 * 1024 * 1024) {
    review.value = { kind: 'refused', reason: 'O arquivo excede 2 MiB.' }
    busy.value = false
    return
  }
  busy.value = true
  try {
    const loaded = await workflow.readFile(file)
    if (identity === readIdentity && loaded.kind === 'loaded')
      input.value = loaded.input
    if (identity === readIdentity && loaded.kind === 'refused')
      review.value = loaded
  } catch {
    if (identity === readIdentity)
      review.value = {
        kind: 'refused',
        reason: 'Não foi possível ler o arquivo. Selecione-o novamente.',
      }
  } finally {
    if (identity === readIdentity) busy.value = false
  }
}
function preview() {
  confirmed.value = false
  status.value = ''
  review.value = workflow.preview(input.value, {
    policies: policies.value,
    purifier: purifier.value,
  })
}
function download() {
  if (review.value?.kind !== 'review') return
  const prepared = workflow.confirm(review.value.revision, confirmed.value)
  if (!prepared) {
    invalidate()
    status.value = 'A revisão expirou. Revise o arquivo novamente.'
    return
  }
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(prepared.bytes).buffer], {
      type: 'text/plain;charset=utf-8',
    }),
  )
  const link = document.createElement('a')
  link.href = url
  link.download = prepared.name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
  invalidate()
  status.value =
    'Cópia preparada liberada para download. O arquivo original foi preservado.'
}
onBeforeUnmount(() => {
  readIdentity++
  workflow.invalidate()
})
</script>

<template>
  <main class="preparation">
    <h1>Preparar arquivo U1</h1>
    <p>
      Revisão local de G-code UTF-8, até 2 MiB e 30.000 linhas. O original
      permanece intacto. Não conecta à impressora, não envia arquivos e não
      inicia impressão.
    </p>
    <p>
      Selecione as políticas desejadas. Arquivos 3MF, compactados, binários e
      quebras de linha mistas não são suportados. Não há seleção automática de
      políticas nem paridade completa com u1control.
    </p>
    <form :aria-busy="busy" @submit.prevent="preview">
      <label for="u1-file">Arquivo G-code local</label>
      <input
        id="u1-file"
        type="file"
        accept=".gcode,.gco,.g"
        @change="selectFile"
      />
      <p v-if="busy" role="status">Lendo arquivo…</p>
      <p v-if="input">Arquivo: {{ input.name }}</p>
      <fieldset @change="invalidate">
        <legend>Políticas explícitas</legend>
        <label v-for="choice in choices" :key="choice.key"
          ><input v-model="policies" type="checkbox" :value="choice.key" />
          {{ choice.label }}</label
        >
        <label for="purifier">Purificador</label>
        <select id="purifier" v-model="purifier">
          <option value="unchanged">Preservar comandos existentes</option>
          <option value="keep-warm">Manter aquecido</option>
          <option value="weak">Fraco</option>
          <option value="strong">Forte</option>
        </select>
      </fieldset>
      <p>
        A preparação inclui um comentário de versão. Políticas sem comandos
        correspondentes podem não produzir outras alterações. A elevação por
        objeto depende dos metadados de altura e sequência presentes no arquivo.
      </p>
      <Button type="submit" :disabled="busy">Revisar alterações</Button>
    </form>
    <p v-if="review?.kind === 'refused'" role="alert">{{ review.reason }}</p>
    <section v-if="review?.kind === 'review'" aria-label="Revisão exata">
      <h2>Revisão exata do arquivo</h2>
      <p>
        Compare o conteúdo completo antes de confirmar. Destino:
        {{ review.name }}
      </p>
      <label for="before">Original</label>
      <textarea
        id="before"
        :value="review.before"
        readonly
        rows="12"
        spellcheck="false"
      />
      <label for="after">Cópia preparada</label>
      <textarea
        id="after"
        :value="review.after"
        readonly
        rows="12"
        spellcheck="false"
      />
      <label
        ><input v-model="confirmed" type="checkbox" /> Revisei o conteúdo e
        confirmo o download desta cópia preparada.</label
      >
      <Button :disabled="!confirmed" @click="download"
        >Baixar cópia preparada</Button
      >
    </section>
    <p role="status">{{ status }}</p>
  </main>
</template>

<style scoped>
.preparation {
  max-width: 64rem;
  margin: auto;
  padding: var(--space-4);
  overflow-wrap: anywhere;
}
form,
fieldset,
section {
  display: grid;
  gap: var(--space-3);
  min-width: 0;
}
fieldset {
  margin: 0;
  border: 1px solid var(--color-border);
}
input,
select,
textarea {
  max-width: 100%;
  font: inherit;
}
textarea {
  width: 100%;
  box-sizing: border-box;
}
input:focus-visible,
select:focus-visible,
textarea:focus-visible {
  outline: var(--focus-ring);
  outline-offset: var(--focus-offset-compact);
}
</style>
