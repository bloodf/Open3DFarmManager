// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

import type { Matrix4 } from './embedder-frames.ts'

const identity: Matrix4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function numbers(text: string): number[] {
  return text.trim()
    ? text
        .trim()
        .split(/\s+/u)
        .map((token) => {
          if (
            !/^[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|inf(?:inity)?|nan)$/iu.test(
              token,
            )
          )
            throw new Error(`invalid float: ${token}`)
          return Number(
            token
              .replace(/^[+]?inf(?:inity)?$/iu, 'Infinity')
              .replace(/^-inf(?:inity)?$/iu, '-Infinity'),
          )
        })
    : []
}

function fmt(value: number): string {
  if (Number.isNaN(value)) return 'nan'
  if (!Number.isFinite(value)) return value < 0 ? '-inf' : 'inf'
  if (value === 0) return '0'
  const exponential = value.toExponential(8)
  const [mantissa = '', exponentText = '0'] = exponential.split('e')
  const exponent = Number(exponentText)
  if (exponent < -4 || exponent >= 9) {
    const trimmed = mantissa.replace(/\.?0+$/u, '')
    return `${trimmed}e${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`
  }
  return Number(exponential)
    .toFixed(Math.max(0, 8 - exponent))
    .replace(/(\.\d*?)0+$/u, '$1')
    .replace(/\.$/u, '')
}

/** Convert a 3MF transform to a row-major 4x4 matrix. */
export function from_3mf(text: string | null | undefined): Matrix4 {
  if (!text?.trim()) return identity
  const a = numbers(text)
  if (a.length !== 12) throw new Error('a 3MF transform has 12 numbers')
  return [
    a[0]!,
    a[3]!,
    a[6]!,
    a[9]!,
    a[1]!,
    a[4]!,
    a[7]!,
    a[10]!,
    a[2]!,
    a[5]!,
    a[8]!,
    a[11]!,
    0,
    0,
    0,
    1,
  ]
}

export function to_3mf(m: Matrix4): string {
  return [
    m[0],
    m[4],
    m[8],
    m[1],
    m[5],
    m[9],
    m[2],
    m[6],
    m[10],
    m[3],
    m[7],
    m[11],
  ]
    .map(fmt)
    .join(' ')
}

/** Parse an Orca model_settings row-major matrix. */
export function from_config(text: string): Matrix4 {
  const a = numbers(text)
  if (a.length !== 16) throw new Error('a config matrix has 16 numbers')
  return [
    a[0]!,
    a[1]!,
    a[2]!,
    a[3]!,
    a[4]!,
    a[5]!,
    a[6]!,
    a[7]!,
    a[8]!,
    a[9]!,
    a[10]!,
    a[11]!,
    a[12]!,
    a[13]!,
    a[14]!,
    a[15]!,
  ]
}

export function to_config(m: Matrix4): string {
  return m.map(fmt).join(' ')
}
