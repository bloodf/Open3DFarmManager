// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723

export function assignmentFieldErrors(input: {
  agentId: string
  printerKey: string
  confirmed: boolean
}) {
  return {
    agentId: input.agentId ? '' : 'Selecione um Connector aprovado.',
    printerKey:
      input.printerKey.length >= 1 && input.printerKey.length <= 128
        ? ''
        : 'Informe uma chave de 1 a 128 unidades UTF-16.',
    confirmed: input.confirmed
      ? ''
      : 'Confirme a configuração local neste Connector.',
  }
}
