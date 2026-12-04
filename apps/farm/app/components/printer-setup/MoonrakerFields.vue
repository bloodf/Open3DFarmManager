<!-- SPDX-License-Identifier: AGPL-3.0-or-later
Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee -->
<script setup lang="ts">
import { usePrinterSetup } from '../../utils/printer-setup-state.ts'
import { useU1OnboardingEvidence } from '../../utils/u1-onboarding-evidence.ts'

const setup = usePrinterSetup()
const {
  moonrakerOrigin,
  moonrakerApiKey,
  moonrakerUsername,
  moonrakerPassword,
} = setup
const u1Review = useU1OnboardingEvidence(setup)
</script>

<template>
  <label for="moonraker-origin">Origem HTTP(S) do Moonraker</label>
  <input
    id="moonraker-origin"
    v-model="moonrakerOrigin"
    required
    maxlength="256"
    type="text"
    autocomplete="off"
    spellcheck="false"
    aria-describedby="moonraker-origin-help"
  />
  <p id="moonraker-origin-help">
    Ex.: 192.168.1.50:7125 ou https://moonraker.local. Sem credenciais, caminho
    ou consulta.
  </p>
  <label for="moonraker-api-key">Chave de API (opcional)</label>
  <input
    id="moonraker-api-key"
    v-model="moonrakerApiKey"
    type="password"
    maxlength="256"
    autocomplete="off"
    aria-describedby="moonraker-key-help"
  />
  <p id="moonraker-key-help">
    A chave será guardada somente na configuração privada do Connector.
    {{ moonrakerApiKey ? 'Chave configurada.' : 'Chave não configurada.' }}
  </p>
  <label for="moonraker-username">Usuário (alternativa à chave)</label>
  <input
    id="moonraker-username"
    v-model="moonrakerUsername"
    maxlength="256"
    autocomplete="off"
  />
  <label for="moonraker-password">Senha</label>
  <input
    id="moonraker-password"
    v-model="moonrakerPassword"
    type="password"
    maxlength="256"
    autocomplete="new-password"
  />
  <p>
    Suporte não qualificado. O Connector verifica o Moonraker em modo somente
    leitura antes de aceitar.
  </p>
  <section v-if="u1Review" aria-labelledby="u1-requirements-heading">
    <h3 id="u1-requirements-heading">Revisar requisitos da Snapmaker U1</h3>
    <p>{{ u1Review.connection }}</p>
    <dl>
      <dt>Validação da conexão</dt>
      <dd>{{ u1Review.validation }}</dd>
      <dt>Firmware</dt>
      <dd>{{ u1Review.firmware }}</dd>
      <dt>Serviço de materiais</dt>
      <dd>{{ u1Review.materials }}</dd>
      <dt>Capacidades</dt>
      <dd>{{ u1Review.capabilities }}</dd>
    </dl>
    <p>{{ u1Review.refusal }}</p>
    <p>
      A conexão degradada permanece somente leitura. Comandos do navegador
      exigem conexão direta WebRTC e autorização do Connector.
    </p>
  </section>
</template>

<style scoped src="./printer-setup.css"></style>
