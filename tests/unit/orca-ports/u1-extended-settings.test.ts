// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { describe, expect, it } from 'vitest'
import {
  normalizeU1ExtendedSettings,
  observeU1ExtendedSettings,
  observeU1ExtendedStatus,
} from '../../../packages/shared/src/orca-u1/u1-extended-settings.ts'

describe('U1 extended firmware observations', () => {
  it('normalizes firmware groups and preserves their order and fields', () => {
    expect(
      normalizeU1ExtendedSettings({
        network: {
          label: 'Network',
          items: [
            {
              id: 'ssh',
              current: false,
              description: 'Remote access',
              options: {
                enabled: {
                  label: 'On',
                  confirm: true,
                  inputs: [
                    { name: 'PASSWORD', placeholder: 'secret', regex: '.+' },
                  ],
                },
                disabled: { hidden: true },
              },
            },
            { id: 'new-feature', current: 12, options: {} },
          ],
        },
      }),
    ).toEqual({
      kind: 'ok',
      value: [
        {
          id: 'network',
          label: 'Network',
          items: [
            {
              id: 'ssh',
              label: 'ssh',
              description: 'Remote access',
              help_url: '',
              current: 'False',
              hidden: false,
              print_safe: true,
              options: [
                {
                  value: 'enabled',
                  label: 'On',
                  confirm: 'Apply this change?',
                  hidden: false,
                  inputs: [
                    {
                      name: 'PASSWORD',
                      label: 'PASSWORD',
                      placeholder: 'secret',
                      regex: '.+',
                    },
                  ],
                },
                {
                  value: 'disabled',
                  label: 'disabled',
                  confirm: '',
                  hidden: true,
                  inputs: [],
                },
              ],
            },
            {
              id: 'new-feature',
              label: 'new-feature',
              description: '',
              help_url: '',
              current: '12',
              hidden: false,
              print_safe: false,
              options: [],
            },
          ],
        },
      ],
    })
  })
  it('refuses malformed settings instead of accepting partial results', () => {
    expect(
      normalizeU1ExtendedSettings({
        main: {
          items: [
            { id: 'ssh', options: { yes: { inputs: [{ name: 'invalid' }] } } },
          ],
        },
      }),
    ).toEqual({
      kind: 'refused',
      reason: "Firmware Config sent settings u1control can't read (input)",
    })
    expect(
      normalizeU1ExtendedSettings({
        main: { items: [{ id: 'a'.repeat(65), options: {} }] },
      }),
    ).toEqual({
      kind: 'refused',
      reason: "Firmware Config sent settings u1control can't read (setting)",
    })
    expect(
      normalizeU1ExtendedSettings({
        main: { items: [{ id: 'a'.repeat(64), options: {} }] },
      }).kind,
    ).toBe('ok')
    expect(
      normalizeU1ExtendedSettings({
        main: { items: [], label: 'x'.repeat(1_000_001) },
      }),
    ).toEqual({
      kind: 'refused',
      reason: 'input exceeds limits or is not JSON',
    })
  })
  it('classifies observed status without losing unknown data', () => {
    expect(
      observeU1ExtendedStatus({
        kind: 'http',
        status: 200,
        contentType: 'application/json',
        body: '{"version":"2", "future":{"x":[1,true,null]}}',
      }),
    ).toEqual({
      status: { version: '2', future: { x: [1, true, null] } },
      conclusive: true,
    })
    expect(
      observeU1ExtendedStatus({
        kind: 'http',
        status: 200,
        contentType: 'text/html',
        body: '{}',
      }),
    ).toEqual({ status: null, conclusive: true })
    expect(
      observeU1ExtendedStatus({
        kind: 'http',
        status: 503,
        contentType: '',
        body: '',
      }),
    ).toEqual({ status: null, conclusive: false })
    expect(
      observeU1ExtendedStatus({
        kind: 'http',
        status: 404,
        contentType: '',
        body: '',
      }),
    ).toEqual({ status: null, conclusive: true })
    expect(
      observeU1ExtendedStatus({
        kind: 'http',
        status: 200,
        contentType: 'application/json',
        body: '{',
      }),
    ).toEqual({ status: null, conclusive: false })
    expect(observeU1ExtendedStatus({ kind: 'network-error' })).toEqual({
      status: null,
      conclusive: false,
    })
  })
  it('keeps numeric keys in firmware JSON order and rejects oversized sparse arrays', () => {
    expect(
      observeU1ExtendedSettings({
        kind: 'http',
        status: 200,
        contentType: 'application/json',
        body: '{"12":{"items":[{"id":"ssh","options":{"10":{},"2":{}}}]},"2":{"items":[]}}',
      }),
    ).toEqual({
      kind: 'ok',
      value: [
        {
          id: '12',
          label: '12',
          items: [
            {
              id: 'ssh',
              label: 'ssh',
              description: '',
              help_url: '',
              current: '',
              hidden: false,
              print_safe: true,
              options: [
                {
                  value: '10',
                  label: '10',
                  confirm: '',
                  hidden: false,
                  inputs: [],
                },
                {
                  value: '2',
                  label: '2',
                  confirm: '',
                  hidden: false,
                  inputs: [],
                },
              ],
            },
          ],
        },
        { id: '2', label: '2', items: [] },
      ],
    })
    expect(
      normalizeU1ExtendedSettings({
        group: { items: new Array(1_000_000_000) },
      }),
    ).toEqual({
      kind: 'refused',
      reason: 'input exceeds limits or is not JSON',
    })
  })
  it('decodes settings responses and refuses broken answers', () => {
    expect(
      observeU1ExtendedSettings({
        kind: 'http',
        status: 200,
        contentType: 'application/json',
        body: '{"general":{"items":[]}}',
      }),
    ).toEqual({
      kind: 'ok',
      value: [{ id: 'general', label: 'general', items: [] }],
    })
    expect(
      observeU1ExtendedSettings({
        kind: 'http',
        status: 200,
        contentType: 'application/json',
        body: '{',
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid JSON' })
  })
})
