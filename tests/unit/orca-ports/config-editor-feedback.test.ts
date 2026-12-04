import { describe, expect, it } from 'vitest'
import { configEditorFeedback } from '../../../apps/farm/app/utils/orca-config-editor-feedback/state.ts'

describe('config editor save bar parity', () => {
  it('disables discard and save when unchanged', () => {
    expect(configEditorFeedback(false, false)).toEqual({
      status: '',
      discardDisabled: true,
      saveDisabled: true,
    })
  })

  it('exposes unsaved changes and permits both actions', () => {
    expect(configEditorFeedback(true, false)).toEqual({
      status: 'Alterações não salvas.',
      discardDisabled: false,
      saveDisabled: false,
    })
  })

  it('reports a pending save and prevents repeat actions', () => {
    expect(configEditorFeedback(true, true)).toEqual({
      status: 'Salvando…',
      discardDisabled: true,
      saveDisabled: true,
    })
    expect(configEditorFeedback(false, true).saveDisabled).toBe(true)
  })
})
