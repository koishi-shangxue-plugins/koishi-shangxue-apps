import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_PASSIVE_REPLY_TTL_MS,
  PassiveReplyCache,
} from '../src/overflow/passive-reply-cache'

test('PassiveReplyCache caches latest group and private sessions and indexes by messageId', () => {
  const cache = new PassiveReplyCache({ ttlMs: 290_000 })
  assert.equal(cache.ttl, DEFAULT_PASSIVE_REPLY_TTL_MS)

  const t0 = 1_700_000_000_000
  const groupSession1 = {
    type: 'message',
    platform: 'qq',
    selfId: '102030405',
    channelId: 'GROUP_OPENID_1',
    guildId: 'GROUP_OPENID_1',
    userId: 'USER_OPENID_1',
    messageId: 'ROBOT1.0_msg_1',
    isDirect: false,
  }
  const groupSession2 = {
    type: 'message',
    platform: 'qq',
    selfId: '102030405',
    channelId: 'GROUP_OPENID_1',
    guildId: 'GROUP_OPENID_1',
    userId: 'USER_OPENID_2',
    messageId: 'ROBOT1.0_msg_2',
    isDirect: false,
  }
  const privateSession = {
    type: 'message',
    platform: 'qq',
    selfId: '102030405',
    channelId: 'USER_OPENID_PRIVATE',
    userId: 'USER_OPENID_PRIVATE',
    messageId: 'ROBOT1.0_dm_1',
    isDirect: true,
  }

  cache.record(groupSession1, t0)
  cache.record(groupSession2, t0 + 1000)
  cache.record(privateSession, t0 + 2000)

  // Latest group session is groupSession2
  const latestGroup = cache.getLatest(groupSession1, t0 + 5000)
  assert.equal(latestGroup?.messageId, 'ROBOT1.0_msg_2')
  assert.equal(latestGroup?.session, groupSession2)

  // Earlier messageId is still retrievable via getByMessageId
  const byMsg1 = cache.getByMessageId(groupSession1, 'ROBOT1.0_msg_1', t0 + 5000)
  assert.equal(byMsg1?.session, groupSession1)

  // Private sessions are isolated by adapter.
  const latestDmRaw = cache.getLatest(privateSession, t0 + 5000)
  const otherPlatform = cache.getLatest({ ...privateSession, platform: 'other' }, t0 + 5000)
  assert.equal(latestDmRaw?.session, privateSession)
  assert.equal(otherPlatform, undefined)
})

test('PassiveReplyCache expires entries strictly at TTL boundary and supports cleanup()', () => {
  const ttlMs = 5000
  const cache = new PassiveReplyCache({ ttlMs })
  const t0 = 1_700_000_000_000
  const group = { platform: 'qq', selfId: '102030405', channelId: 'GROUP_A' }
  const dm = { ...group, channelId: 'USER_B', userId: 'USER_B', isDirect: true }

  cache.record({
    type: 'message',
    platform: 'qq',
    selfId: '102030405',
    channelId: 'GROUP_A',
    guildId: 'GROUP_A',
    userId: 'USER_A',
    messageId: 'ROBOT1.0_expiring',
    isDirect: false,
  }, t0)

  cache.record({
    type: 'message',
    platform: 'qq',
    selfId: '102030405',
    channelId: 'USER_B',
    userId: 'USER_B',
    messageId: 'ROBOT1.0_fresh',
    isDirect: true,
  }, t0 + 3000)

  // Just before TTL (t0 + 4999) -> still valid
  assert.equal(cache.getLatest(group, t0 + 4999)?.messageId, 'ROBOT1.0_expiring')
  assert.equal(cache.getByMessageId(group, 'ROBOT1.0_expiring', t0 + 4999)?.messageId, 'ROBOT1.0_expiring')

  // At exact TTL (t0 + 5000) -> GROUP_A expired, USER_B still valid
  assert.equal(cache.getLatest(group, t0 + 5000), undefined)
  assert.equal(cache.getByMessageId(group, 'ROBOT1.0_expiring', t0 + 5000), undefined)
  assert.equal(cache.groupSize, 0)
  assert.equal(cache.getLatest(dm, t0 + 5000)?.messageId, 'ROBOT1.0_fresh')

  // After USER_B expires too -> cleanup removes remaining stale entries
  const removed = cache.cleanup(t0 + 9000)
  assert.ok(removed > 0)
  assert.equal(cache.privateSize, 0)
  assert.equal(cache.messageIndexSize, 0)
  assert.equal(cache.getRecentSessions(t0 + 9000).length, 0)
})

test('PassiveReplyCache ignores non-message events without message/event tokens', () => {
  const cache = new PassiveReplyCache({ ttlMs: 10_000 })
  const recorded = cache.record({
    type: 'guild-member-added',
    platform: 'qq',
    selfId: '102030405',
    guildId: 'GROUP_X',
    userId: 'USER_X',
    isDirect: false,
  })
  assert.equal(recorded, null)
  assert.equal(cache.groupSize, 0)
})
