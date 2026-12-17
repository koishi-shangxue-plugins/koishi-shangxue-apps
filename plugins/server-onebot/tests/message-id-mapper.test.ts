import test from 'node:test'
import assert from 'node:assert/strict'
import {
  INT32_MAX,
  INT32_MIN_POSITIVE,
  MessageIdMapper,
  isCanonicalPositiveInt32String,
  isPositiveInt32,
} from '../src/overflow/message-id-mapper'

test('MessageIdMapper maps QQ ROBOT1.0_ string IDs to strictly positive int32 numbers and round-trips', () => {
  const mapper = new MessageIdMapper()
  const qqMsgId = 'ROBOT1.0_6ALApn.1a2b3c4d5e6f7g8h9i0j'

  const numId = mapper.toNumeric(qqMsgId)
  assert.equal(typeof numId, 'number')
  assert.ok(isPositiveInt32(numId))
  assert.equal(numId, 1)

  // JSON serialization produces a JSON number, not a string
  const parsed = JSON.parse(JSON.stringify({ message_id: numId }))
  assert.equal(typeof parsed.message_id, 'number')
  assert.equal(parsed.message_id, numId)

  // Idempotent on repeated calls
  assert.equal(mapper.toNumeric(qqMsgId), numId)

  // Bidirectional restoration (both number and numeric string inputs)
  assert.equal(mapper.toPlatform(numId), qqMsgId)
  assert.equal(mapper.toPlatform(String(numId)), qqMsgId)
  assert.equal(mapper.resolvePlatformId(numId), qqMsgId)
  assert.equal(mapper.resolvePlatformId(String(numId)), qqMsgId)
})

test('MessageIdMapper preserves valid canonical int32 numeric strings and avoids collisions', () => {
  const mapper = new MessageIdMapper()

  // Non-QQ adapter numeric int32 IDs pass through directly
  assert.equal(mapper.toNumeric('123456'), 123456)
  assert.equal(mapper.toPlatform(123456), '123456')
  assert.equal(mapper.toNumeric('2147483647'), INT32_MAX)
  assert.equal(mapper.toPlatform(INT32_MAX), '2147483647')

  // Uncached numeric ID resolves back to its string form
  assert.equal(mapper.toPlatform(999999), undefined)
  assert.equal(mapper.resolvePlatformId(999999), '999999')

  // Collision check: allocate synthetic ID 1 first, then pass platform ID "1"
  const mapper2 = new MessageIdMapper()
  const qqId = 'ROBOT1.0_takes_slot_1'
  const slot1 = mapper2.toNumeric(qqId)
  assert.equal(slot1, 1)

  const numericOneMapped = mapper2.toNumeric('1')
  assert.notEqual(numericOneMapped, slot1)
  assert.ok(isPositiveInt32(numericOneMapped))
  assert.equal(mapper2.toPlatform(slot1), qqId)
  assert.equal(mapper2.toPlatform(numericOneMapped), '1')
})

test('MessageIdMapper maps out-of-range, negative, zero, and leading-zero IDs into positive int32', () => {
  const mapper = new MessageIdMapper()
  const cases = [
    '7344002220917200861', // int64 snowflake (> INT32_MAX)
    '2147483648',          // INT32_MAX + 1
    '-42',                 // negative
    '0',                   // zero
    '00123',               // leading zeros (must round-trip faithfully)
  ]

  for (const raw of cases) {
    assert.equal(isCanonicalPositiveInt32String(raw), false)
    const mapped = mapper.toNumeric(raw)
    assert.ok(isPositiveInt32(mapped), `expected positive int32 for ${raw}, got ${mapped}`)
    assert.equal(mapper.toPlatform(mapped), raw)
  }
})

test('MessageIdMapper enforces maxSize with LRU eviction and refreshes recency on access', () => {
  const mapper = new MessageIdMapper({ maxSize: 3 })

  const idA = mapper.toNumeric('ROBOT1.0_A', { channelId: 'g1' })
  const idB = mapper.toNumeric('ROBOT1.0_B', { channelId: 'g2' })
  const idC = mapper.toNumeric('ROBOT1.0_C', { channelId: 'g3' })
  assert.equal(mapper.size, 3)

  // Touch A via reverse lookup so B becomes the least-recently-used entry
  assert.equal(mapper.toPlatform(idA), 'ROBOT1.0_A')

  // Adding D evicts B, keeping A, C, D
  const idD = mapper.toNumeric('ROBOT1.0_D', { channelId: 'g4' })
  assert.equal(mapper.size, 3)

  assert.equal(mapper.hasPlatform('ROBOT1.0_B', { channelId: 'g2' }), false)
  assert.equal(mapper.hasNumeric(idB), false)
  assert.equal(mapper.toPlatform(idB), undefined)
  assert.equal(mapper.getMetadata(idB), undefined)

  assert.equal(mapper.toPlatform(idA), 'ROBOT1.0_A')
  assert.equal(mapper.getMetadata(idA)?.channelId, 'g1')
  assert.equal(mapper.toPlatform(idC), 'ROBOT1.0_C')
  assert.equal(mapper.toPlatform(idD), 'ROBOT1.0_D')
})

test('QQ reference aliases stay scoped to their bot, group and original cache entry', () => {
  const mapper = new MessageIdMapper({ maxSize: 2 })
  const route = { platform: 'mock', selfId: 'bot', channelId: 'group' }
  const ref = 'REFIDX_42'
  mapper.rememberReference(mapper.toNumeric('FIRST', route), ref)
  assert.equal(mapper.resolveReference(route, ref), 'FIRST')
  assert.equal(mapper.resolveReference({ ...route, selfId: 'other' }, ref), ref)
  assert.equal(mapper.resolveReference({ ...route, channelId: 'other' }, ref), ref)
  mapper.rememberReference(mapper.toNumeric('SECOND', route), ref)
  mapper.toNumeric('THIRD')
  assert.equal(mapper.resolveReference(route, ref), 'SECOND')
  mapper.toNumeric('FOURTH')
  assert.equal(mapper.resolveReference(route, ref), ref)
  mapper.rememberReference(mapper.toNumeric('FIFTH', route), ref)
  mapper.clear()
  assert.equal(mapper.resolveReference(route, ref), ref)
})

test('MessageIdMapper wraps cleanly from INT32_MAX back to 1 while skipping occupied IDs', () => {
  const mapper = new MessageIdMapper({ maxSize: 10, initialId: INT32_MAX - 1 })

  // Pre-occupy slot 1 via pass-through numeric ID "1"
  assert.equal(mapper.toNumeric('1'), 1)

  const id1 = mapper.toNumeric('ROBOT1.0_near_max_1')
  const id2 = mapper.toNumeric('ROBOT1.0_near_max_2')
  const id3 = mapper.toNumeric('ROBOT1.0_wrapped')

  assert.equal(id1, INT32_MAX - 1)
  assert.equal(id2, INT32_MAX)
  // Slot 1 is occupied by '1', so wrap-around skips 1 and lands on 2
  assert.equal(id3, INT32_MIN_POSITIVE + 1)

  assert.equal(mapper.toPlatform(1), '1')
  assert.equal(mapper.toPlatform(id1), 'ROBOT1.0_near_max_1')
  assert.equal(mapper.toPlatform(id2), 'ROBOT1.0_near_max_2')
  assert.equal(mapper.toPlatform(id3), 'ROBOT1.0_wrapped')
})
