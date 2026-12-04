// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { prepareU1Gcode } from '../../../../packages/shared/src/orca-u1/u1-gcode-process-plan.ts'

export type PreparationPolicy =
  | 'chamberWait'
  | 'wholeBedMesh'
  | 'byObjectLiftFix'
  | 'realTotalLayers'
  | 'fanOffProbing'
export const preparationPolicies: readonly PreparationPolicy[] = [
  'chamberWait',
  'wholeBedMesh',
  'byObjectLiftFix',
  'realTotalLayers',
  'fanOffProbing',
]
export type PreparationSelection = {
  policies: readonly PreparationPolicy[]
  purifier: 'unchanged' | 'keep-warm' | 'weak' | 'strong'
}
export type PreparationReview =
  | {
      kind: 'review'
      revision: number
      name: string
      before: string
      after: string
      changed: boolean
    }
  | { kind: 'refused'; reason: string }
const MAX_BYTES = 2 * 1024 * 1024

/** Local, single-file review. Replacing input or choices invalidates every earlier confirmation. */
export function createU1PreparationWorkflow() {
  let revision = 0
  let pending: { revision: number; name: string; bytes: Uint8Array } | undefined
  function invalidate() {
    revision++
    pending = undefined
  }
  return {
    invalidate,
    async readFile(file: {
      name: string
      size: number
      arrayBuffer(): Promise<ArrayBuffer>
    }) {
      invalidate()
      const identity = revision
      if (file.size > MAX_BYTES)
        return { kind: 'refused', reason: 'O arquivo excede 2 MiB.' } as const
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        if (identity !== revision) return { kind: 'stale' } as const
        return { kind: 'loaded', input: { name: file.name, bytes } } as const
      } catch {
        if (identity !== revision) return { kind: 'stale' } as const
        return {
          kind: 'refused',
          reason: 'Não foi possível ler o arquivo. Selecione-o novamente.',
        } as const
      }
    },
    preview(
      input: { name: string; bytes: Uint8Array } | null,
      selection: PreparationSelection,
    ): PreparationReview {
      invalidate()
      const refuse = (reason: string): PreparationReview => ({
        kind: 'refused',
        reason,
      })
      if (!input) return refuse('Selecione um arquivo G-code local.')
      if (!/^[^/\\\x00-\x1f]{1,180}\.(gcode|gco|g)$/i.test(input.name))
        return refuse(
          'Formato não suportado. Use G-code de texto UTF-8, sem compactação.',
        )
      if (!input.bytes.length || input.bytes.length > MAX_BYTES)
        return refuse('O arquivo deve conter entre 1 byte e 2 MiB.')
      if (
        !['unchanged', 'keep-warm', 'weak', 'strong'].includes(
          selection.purifier,
        ) ||
        selection.policies.some((p) => !preparationPolicies.includes(p))
      )
        return refuse('Seleção de políticas inválida.')
      if (!selection.policies.length && selection.purifier === 'unchanged')
        return refuse('Selecione ao menos uma política explicitamente.')
      let before: string
      try {
        before = new TextDecoder('utf-8', {
          fatal: true,
          ignoreBOM: true,
        }).decode(input.bytes)
      } catch {
        return refuse('O arquivo não contém texto UTF-8 válido.')
      }
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(before))
        return refuse(
          'O arquivo contém dados binários ou caracteres de controle.',
        )
      const bom = before.startsWith('\uFEFF') ? '\uFEFF' : ''
      const body = before.slice(bom.length)
      const crlf = body.includes('\r\n')
      if (/\r(?!\n)/.test(body) || (crlf && /(?<!\r)\n/.test(body)))
        return refuse(
          'Quebras de linha mistas ou não suportadas. O original foi preservado.',
        )
      const newline = crlf ? '\r\n' : '\n'
      const finalNewline = body.endsWith(newline)
      const lines = (
        finalNewline ? body.slice(0, -newline.length) : body
      ).split(newline)
      if (lines.length > 30000 || lines.some((line) => line.length > 4096))
        return refuse(
          'Limite de revisão: 30.000 linhas e 4.096 caracteres por linha.',
        )
      // The upstream process restores purifier markers even in off mode. Refuse that ambiguity.
      if (lines.some((line) => line.startsWith('; u1control: purifier')))
        return refuse(
          'Arquivo já preparado com purificador. Revise o arquivo original para preservar políticas anteriores.',
        )
      try {
        const result = prepareU1Gcode(lines, {
          version: 'OpenFarm-local-9a3e3e0',
          purifier:
            selection.purifier === 'unchanged' ? 'off' : selection.purifier,
          chamberWait: selection.policies.includes('chamberWait'),
          wholeBedMesh: selection.policies.includes('wholeBedMesh'),
          byObjectLiftFix: selection.policies.includes('byObjectLiftFix'),
          realTotalLayers: selection.policies.includes('realTotalLayers'),
          fanOffProbing: selection.policies.includes('fanOffProbing'),
        })
        const after =
          bom + result.lines.join(newline) + (finalNewline ? newline : '')
        const name = input.name.replace(/\.[^.]+$/, '') + '.preparado.gcode'
        pending = { revision, name, bytes: new TextEncoder().encode(after) }
        return {
          kind: 'review',
          revision,
          name,
          before,
          after,
          changed: before !== after,
        }
      } catch {
        return refuse(
          'A política recusou este conteúdo. Nenhum resultado foi liberado.',
        )
      }
    },
    confirm(
      expectedRevision: number,
      confirmed: boolean,
    ): { name: string; bytes: Uint8Array } | null {
      if (!confirmed || !pending || pending.revision !== expectedRevision)
        return null
      const result = { name: pending.name, bytes: pending.bytes.slice() }
      invalidate()
      return result
    },
  }
}
