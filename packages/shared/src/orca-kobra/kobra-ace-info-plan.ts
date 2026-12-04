// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

export type KobraAceInfoPlan = {
  multi_color_box: [
    {
      id: number
      slots: [{ index: number; type: string; color: [number, number, number] }]
    },
  ]
}

export type KobraAceInfoResult =
  | { kind: 'plan'; payload: KobraAceInfoPlan }
  | {
      kind: 'refused'
      reason:
        'invalid-box-id' | 'invalid-slot' | 'invalid-type' | 'invalid-color'
    }

/** Builds data only. The caller must not interpret this plan as command authority. */
export function buildKobraAceInfoPlan(input: {
  boxId: unknown
  localSlot: unknown
  type: unknown
  color: unknown
}): KobraAceInfoResult {
  const { boxId, localSlot, type, color } = input
  if (
    typeof boxId !== 'number' ||
    !Number.isInteger(boxId) ||
    boxId < -1 ||
    boxId > 3
  )
    return { kind: 'refused', reason: 'invalid-box-id' }
  if (
    typeof localSlot !== 'number' ||
    !Number.isInteger(localSlot) ||
    localSlot < 0 ||
    localSlot > 3
  )
    return { kind: 'refused', reason: 'invalid-slot' }
  if (typeof type !== 'string' || type.length > 64)
    return { kind: 'refused', reason: 'invalid-type' }
  const channelValid = (channel: unknown): channel is number =>
    typeof channel === 'number' &&
    Number.isInteger(channel) &&
    channel >= 0 &&
    channel <= 255
  if (
    !Array.isArray(color) ||
    color.length !== 3 ||
    !channelValid(color[0]) ||
    !channelValid(color[1]) ||
    !channelValid(color[2])
  )
    return { kind: 'refused', reason: 'invalid-color' }

  return {
    kind: 'plan',
    payload: {
      multi_color_box: [
        {
          id: boxId,
          slots: [
            {
              index: localSlot,
              type: type.toUpperCase(),
              color: [color[0], color[1], color[2]],
            },
          ],
        },
      ],
    },
  }
}
