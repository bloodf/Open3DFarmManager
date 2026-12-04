// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
// src/kobracontrol/ace.py: material normalization and RFID helpers.

/** Limits prevent untrusted printer and library data from causing unbounded work. */
export const MAX_RFID_TEXT_LENGTH = 1024
export const MAX_RFID_VENDORS = 1024

export type RfidMaterialResult<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'refused'; reason: 'invalid-input' | 'input-too-long' }

const aliases: Readonly<Record<string, string>> = {
  PLAPLUS: 'PLA+',
  'PLA PLUS': 'PLA+',
  'SILK PLA': 'PLA SILK',
  PLASILK: 'PLA SILK',
  TPE: 'TPU',
  'PETG PLUS': 'PETG+',
  PA6: 'PA',
  PA12: 'PA',
  PA66: 'PA',
}
const families = [
  'PETG',
  'PLA',
  'ABS',
  'ASA',
  'TPU',
  'PVA',
  'HIPS',
  'PA',
  'PC',
  'PET',
]

function checkText(value: unknown): RfidMaterialResult<string> {
  if (typeof value !== 'string')
    return { kind: 'refused', reason: 'invalid-input' }
  if (value.length > MAX_RFID_TEXT_LENGTH)
    return { kind: 'refused', reason: 'input-too-long' }
  return { kind: 'ok', value }
}

function normalized(value: string): string {
  const material = value
    .toUpperCase()
    .trim()
    .replaceAll('-', ' ')
    .replaceAll('_', ' ')
  return Object.hasOwn(aliases, material)
    ? (aliases[material] ?? material)
    : material
}

function family(value: string): string {
  const material = normalized(value)
  return families.find((prefix) => material.startsWith(prefix)) ?? material
}

export function normalizeMaterial(value: unknown): RfidMaterialResult<string> {
  const checked = checkText(value)
  return checked.kind === 'ok'
    ? { kind: 'ok', value: normalized(checked.value) }
    : checked
}

export function materialFamily(value: unknown): RfidMaterialResult<string> {
  const checked = checkText(value)
  return checked.kind === 'ok'
    ? { kind: 'ok', value: family(checked.value) }
    : checked
}

export interface CombinedRfidType {
  vendor: string
  family: string
}

export function parseCombinedRfidType(
  rawType: unknown,
  vendors: unknown,
): RfidMaterialResult<CombinedRfidType> {
  const checked = checkText(rawType)
  if (checked.kind === 'refused') return checked
  if (!Array.isArray(vendors))
    return { kind: 'refused', reason: 'invalid-input' }
  if (vendors.length > MAX_RFID_VENDORS)
    return { kind: 'refused', reason: 'input-too-long' }
  const known = new Map<string, string>()
  for (const vendor of vendors) {
    const item = checkText(vendor)
    if (item.kind === 'refused') return item
    if (item.value) known.set(item.value.toLowerCase(), item.value)
  }
  const tokens = checked.value.trim().split(/\s+/u).filter(Boolean)
  const vendor =
    tokens.length >= 2 ? known.get(tokens[0]?.toLowerCase() ?? '') : undefined
  const material = vendor ? family(tokens.slice(1).join(' ')) : ''
  return {
    kind: 'ok',
    value:
      vendor && material
        ? { vendor, family: material }
        : { vendor: '', family: '' },
  }
}

export function rfidVariantTokens(
  rawType: unknown,
): RfidMaterialResult<string[]> {
  const checked = checkText(rawType)
  if (checked.kind === 'refused') return checked
  return {
    kind: 'ok',
    value: checked.value
      .trim()
      .split(/\s+/u)
      .filter(Boolean)
      .slice(2)
      .map((token) => token.toLowerCase()),
  }
}
