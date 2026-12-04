// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
// Advisory copy adapted from src/kobracontrol/gcode_check.py. See third_party/orca-ports/orca-gcode-preflight.
import { PrintFileMetadata } from '../../../../packages/shared/src/print-file/metadata.ts'

const messages = {
  'missing-config-block':
    'Bloco de configuração ausente nas janelas verificadas. Desative "Ignorar bloco de configuração do G-code" no perfil da impressora e fatie novamente.',
  'missing-thumbnail':
    'Prévia ausente no início verificado do G-code. Configure uma miniatura, por exemplo 300x300/PNG, e fatie novamente.',
  'non-png-thumbnail':
    'A prévia indicada no G-code não é PNG. Configure uma miniatura 300x300/PNG e fatie novamente.',
}

/** Pure projection of this version's stored evidence; never caches or reads file bytes. */
export function libraryPreflightView(metadata: unknown) {
  const parsed = PrintFileMetadata.safeParse(metadata)
  const preparation = parsed.success ? parsed.data.preparation : undefined
  return {
    summary:
      preparation?.status === 'checked'
        ? 'Verificação limitada do G-code concluída.'
        : preparation?.status === 'unavailable'
          ? 'Verificação do G-code indisponível: não foi possível ler as janelas do arquivo.'
          : 'Verificação do G-code não informada para esta versão.',
    warnings:
      preparation?.status === 'checked'
        ? [...new Set(preparation.findings.map((finding) => finding.code))].map(
            (code) => messages[code],
          )
        : [],
    preset:
      'Perfil do fatiador não verificado: configurações do perfil não informadas.',
    scope:
      'Avisos da referência Kobra X sobre marcas do bloco de configuração e prévias PNG. Esta análise não comprova compatibilidade, segurança ou validação em hardware.',
  }
}
