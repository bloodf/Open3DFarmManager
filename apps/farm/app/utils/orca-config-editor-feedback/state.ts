// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723

export function configEditorFeedback(dirty: boolean, saving: boolean) {
  return {
    status: saving ? 'Salvando…' : dirty ? 'Alterações não salvas.' : '',
    discardDisabled: !dirty || saving,
    saveDisabled: !dirty || saving,
  }
}
