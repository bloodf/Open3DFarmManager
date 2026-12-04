import { describe, expect, it } from 'vitest'
import { vendorFormDirty } from '../../../apps/farm/app/utils/orca-spool-vendor-form/dirty.ts'
import { validateVendorForm } from '../../../apps/farm/app/utils/spool-library-format.ts'

const initial = {
  name: 'Fornecedor',
  emptySpoolWeight: '',
  externalId: '',
  comment: '',
}

describe('vendor form', () => {
  it('tracks unsaved changes and returns to clean when reverted', () => {
    expect(vendorFormDirty({ ...initial }, initial)).toBe(false)
    expect(vendorFormDirty({ ...initial, comment: 'Nota' }, initial)).toBe(true)
    expect(
      vendorFormDirty({ ...initial, emptySpoolWeight: '0' }, initial),
    ).toBe(true)
    expect(vendorFormDirty({ ...initial, comment: '' }, initial)).toBe(false)
  })

  it('validates and preserves the save payload shape', () => {
    expect(
      validateVendorForm({ ...initial, name: '  ', emptySpoolWeight: '-1' }),
    ).toEqual({
      ok: false,
      errors: {
        name: 'Informe o nome do fornecedor.',
        emptySpoolWeight: 'Informe um peso válido maior ou igual a zero.',
      },
    })
    expect(
      validateVendorForm({
        ...initial,
        name: ' Fornecedor ',
        emptySpoolWeight: '0',
      }),
    ).toEqual({
      ok: true,
      payload: {
        name: 'Fornecedor',
        empty_spool_weight: 0,
        external_id: null,
        comment: null,
      },
    })
  })
})
