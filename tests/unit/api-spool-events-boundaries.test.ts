import { describe, expect, test } from 'vitest'
import {
  buildFeedEvent,
  MAX_FEEDS_PER_FARM,
  SpoolFeedBus,
  type FeedSubscriber,
} from '../../apps/farm/server/utils/spool-library/events.ts'

const FARM = '11111111-1111-4111-8111-111111111111'
const OTHER_FARM = '22222222-2222-4222-8222-222222222222'

function listener() {
  const received: string[] = []
  const closed: [number, string][] = []
  const subscriber: FeedSubscriber = {
    send: (text) => void received.push(text),
    close: (code, reason) => void closed.push([code, reason]),
  }
  return { subscriber, received, closed }
}

const event = (poolId: string) =>
  buildFeedEvent('updated', 'spool', poolId, { id: Number(poolId) }, 0)

describe('spool feed delivery scope', () => {
  test('delivers a record event to its own pool and prefixes of that farm only', () => {
    const bus = new SpoolFeedBus()
    const listen = (farmId: string, pool: string[]) => {
      const feed = listener()
      bus.subscribe(farmId, pool, feed.subscriber, 'credential')
      return feed
    }
    const hearing = [
      listen(FARM, []),
      listen(FARM, ['spool']),
      listen(FARM, ['spool', '7']),
    ]
    const silent = [
      listen(FARM, ['spool', '70']),
      listen(FARM, ['filament']),
      listen(FARM, ['filament', '7']),
      listen(OTHER_FARM, []),
      listen(OTHER_FARM, ['spool']),
      listen(OTHER_FARM, ['spool', '7']),
    ]
    const first = event('7')
    const second = buildFeedEvent('deleted', 'spool', '7', { id: 7 }, 1000)

    bus.publish(FARM, [first, second])

    for (const feed of hearing)
      expect(feed.received).toEqual([first.text, second.text])
    for (const feed of silent) expect(feed.received).toEqual([])
  })

  test('a socket whose send throws does not stop later listeners or events', () => {
    const bus = new SpoolFeedBus()
    bus.subscribe(
      FARM,
      [],
      {
        send: () => {
          throw new Error('dead socket')
        },
        close: () => {},
      },
      'credential',
    )
    const sibling = listener()
    bus.subscribe(FARM, [], sibling.subscriber, 'credential')
    const record = listener()
    bus.subscribe(FARM, ['spool', '2'], record.subscriber, 'credential')

    expect(() => bus.publish(FARM, [event('1'), event('2')])).not.toThrow()

    expect(sibling.received).toEqual([event('1').text, event('2').text])
    expect(record.received).toEqual([event('2').text])
  })

  test('keeps the payload as it was when the change happened', () => {
    const payload = { id: 3, location: 'before' }
    const built = buildFeedEvent('updated', 'spool', '3', payload, 0)
    payload.location = 'after'

    expect(JSON.parse(built.text).payload).toEqual({
      id: 3,
      location: 'before',
    })
  })
})

describe('spool feed listener lifetime', () => {
  test('refuses the feed over the farm limit without registering it', () => {
    const bus = new SpoolFeedBus()
    const leave = Array.from({ length: MAX_FEEDS_PER_FARM }, () =>
      bus.subscribe(FARM, ['spool'], listener().subscriber, 'holder'),
    )
    expect(leave.every((release) => release !== undefined)).toBe(true)

    const refused = listener()
    expect(
      bus.subscribe(FARM, [], refused.subscriber, 'refused'),
    ).toBeUndefined()
    bus.publish(FARM, [event('1')])
    bus.closeCredential('refused')
    bus.closeAll()
    expect(refused.received).toEqual([])
    expect(refused.closed).toEqual([])

    // The limit is per farm, not for the process.
    expect(
      bus.subscribe(OTHER_FARM, [], listener().subscriber, 'other'),
    ).toBeDefined()

    // One departure frees one slot, however often it is reported.
    leave[0]!()
    leave[0]!()
    expect(bus.subscribe(FARM, [], listener().subscriber, 'next')).toBeDefined()
    expect(
      bus.subscribe(FARM, [], listener().subscriber, 'over'),
    ).toBeUndefined()
  })

  test('repeated unsubscribe leaves the sibling listener registered', () => {
    const bus = new SpoolFeedBus()
    const gone = listener()
    const stays = listener()
    const leaveGone = bus.subscribe(FARM, [], gone.subscriber, 'credential')!
    const leaveStays = bus.subscribe(FARM, [], stays.subscriber, 'credential')!

    // A socket reports both `error` and `close`.
    leaveGone()
    leaveGone()

    expect(bus.hasSubscribers(FARM)).toBe(true)
    bus.publish(FARM, [event('1')])
    expect(gone.received).toEqual([])
    expect(stays.received).toEqual([event('1').text])
    bus.closeCredential('credential')
    expect(gone.closed).toEqual([])
    expect(stays.closed).toEqual([[4401, 'Unauthorized']])

    leaveStays()
    expect(bus.hasSubscribers(FARM)).toBe(false)
  })

  test('a close that throws does not spare the other feeds on revocation or shutdown', () => {
    const bus = new SpoolFeedBus()
    const broken: FeedSubscriber = {
      send: () => {},
      close: () => {
        throw new Error('already closed')
      },
    }
    bus.subscribe(FARM, [], broken, 'revoked')
    const sameCredential = listener()
    bus.subscribe(FARM, ['spool'], sameCredential.subscriber, 'revoked')
    const otherFarm = listener()
    bus.subscribe(OTHER_FARM, ['vendor', '1'], otherFarm.subscriber, 'kept')

    expect(() => bus.closeCredential('revoked')).not.toThrow()
    expect(sameCredential.closed).toEqual([[4401, 'Unauthorized']])
    expect(otherFarm.closed).toEqual([])

    expect(() => bus.closeAll()).not.toThrow()
    expect(otherFarm.closed).toEqual([[1001, 'Server shutting down']])
  })
})
