import test from 'node:test'
import assert from 'node:assert/strict'
import { h } from 'koishi'
import { ActionRouter } from '../src/action'
import { decodeChannelId, decodeStringId, encodeChannelId, encodeStringId } from '../src/overflow/ids'
import { MessageIdMapper, isPositiveInt32 } from '../src/overflow/message-id-mapper'
import { sessionToOneBotEvent } from '../src/overflow/messages'
import { EntityCache, PassiveReplyCache } from '../src/overflow/passive-reply-cache'
import { createMockContext } from './context'

const author = '9b74c9897bac770ffc029102a200c5de'
const mention = '0009007199254740993123456'
const channel = 'org/repo#208'

function adapter(platform: string, selfId: string) {
  const calls: any[][] = []
  return {
    platform, selfId, calls,
    async sendMessage(channelId, elements, referrer, options) {
      calls.push(['send', channelId, elements, referrer, options?.session])
      return ['same-outbound-id']
    },
    async sendPrivateMessage(userId, elements) {
      calls.push(['private', userId, elements])
      return ['new-dm-id']
    },
    async deleteMessage(...args) { calls.push(['delete', ...args]) },
    async muteGuildMember(...args) { calls.push(['mute', ...args]) },
    async handleGuildMemberRequest(...args) { calls.push(['approve', ...args]) },
    async handleFriendRequest(...args) { calls.push(['friend', ...args]) },
    async getFriendList() { return { data: [{ user: { id: author, name: platform }, nick: 'friend' }] } },
  }
}

function bridge(ctx, overflowMode = false) {
  const config = {
    selfId: '123456', overflowMode,
    messageIdMapper: new MessageIdMapper(), entityCache: new EntityCache(),
    passiveReplyCache: new PassiveReplyCache(),
  }
  const router = new ActionRouter(ctx, config)
  async function receive(bot, changes = {}) {
    const session = {
      bot, platform: bot.platform, selfId: bot.selfId, type: 'message-created',
      userId: author, isDirect: false, guildId: 'org/repo', channelId: channel,
      messageId: '42', elements: [h.text('hello '), h.at(mention)],
      author: { name: bot.platform }, event: { channel: { name: bot.platform } },
      ...changes,
    }
    config.entityCache.recordSession(session)
    config.passiveReplyCache.record(session)
    const event = await sessionToOneBotEvent(session as any, ctx, config.selfId, config)
    return { event: JSON.parse(JSON.stringify(event)), session }
  }
  return { receive, invoke: router.invoke.bind(router), config }
}

for (const overflow of [false, true]) {
  test('adapter, account and subchannel isolation with overflowMode=' + overflow, async () => {
    const a = adapter('github', '123456')
    const b = adapter('telegram', '123456')
    const c = adapter('github', 'app:2')
    const ctx = createMockContext([b, a, c])
    const { receive, invoke } = bridge(ctx, overflow)
    const first = await receive(a)
    const second = await receive(b)
    const third = await receive(c)
    const other = await receive(a, { channelId: 'org/repo#209' })
    const events = [first.event, second.event, third.event, other.event]
    assert.equal(new Set(events.map(e => e.group_id)).size, 4)
    assert.equal(new Set(events.map(e => e.message_id)).size, 4)
    assert.equal(new Set(events.map(e => e.user_id)).size, 3)
    assert.equal(first.event.user_id, other.event.user_id)
    for (const e of events) {
      assert.ok(isPositiveInt32(e.message_id))
      assert.ok(Number.isSafeInteger(e.group_id) && e.group_id > 0)
      assert.ok(Number.isSafeInteger(e.user_id) && e.user_id > 0)
      assert.equal(e.sender.user_id, e.user_id)
      assert.equal(e.self_id, 123456)
      assert.equal(await decodeStringId(e.message[1].data.qq, ctx), mention)
    }
    const { group_id, user_id, message_id } = first.event
    const reply = id => ({ type: 'reply', data: { id } })
    for (const foreign of events.slice(1)) {
      await assert.rejects(invoke('send_group_msg', {
        group_id, message: [reply(message_id), reply(foreign.message_id)],
      }), /different conversation/)
    }
    await assert.rejects(invoke('send_group_msg', { group_id, message: [second.event.message[1]] }), /different adapter/)
    await assert.rejects(invoke('set_group_ban', { group_id, user_id: third.event.user_id }), /different adapter/)
    await assert.rejects(invoke('send_group_msg', { group_id: user_id, message: 'bad type' }))
    await assert.rejects(invoke('send_group_msg', { group_id: '42junk', message: 'bad ID' }))
    assert.equal(a.calls.length + b.calls.length + c.calls.length, 0)

    const sent = await invoke('send_group_msg', {
      group_id: String(group_id), message: [reply(message_id), first.event.message[1]],
    })
    assert.deepEqual(a.calls[0].slice(0, 2), ['send', channel])
    assert.equal(a.calls[0][2][0].attrs.id, '42')
    assert.equal(a.calls[0][2][1].attrs.id, mention)
    assert.equal(a.calls[0][3], 'org/repo')
    assert.equal(a.calls[0][4], first.session)
    const broadcast = await invoke('get_msg', sent)
    assert.equal(broadcast.group_id, group_id)
    assert.equal(broadcast.sender.user_id, 123456)
    await invoke('delete_msg', sent)
    await invoke('set_group_ban', { group_id, user_id, duration: 15 })
    assert.deepEqual(a.calls[1], ['delete', channel, 'same-outbound-id'])
    assert.deepEqual(a.calls[2], ['mute', 'org/repo', author, 15000])
    assert.equal(b.calls.length + c.calls.length, 0)

    const history = await invoke('get_group_msg_history', { group_id })
    assert.deepEqual(history.messages.map(m => m.message_id), [message_id])
    assert.equal((await invoke('get_group_list')).length, 4)
    assert.equal((await invoke('get_group_member_list', { group_id }))[0].user_id, user_id)
    assert.equal((await invoke('get_stranger_info', { user_id })).nickname, 'github')
    const friends = await invoke('get_friend_list')
    assert.deepEqual(friends.map(f => f.user_id), [second.event.user_id, user_id, third.event.user_id])

    const recall = await receive(b, { type: 'message-deleted', operatorId: mention })
    assert.equal(recall.event.message_id, second.event.message_id)
    assert.equal(recall.event.group_id, second.event.group_id)
    assert.equal(recall.event.operator_id, Number(second.event.message[1].data.qq))
    const quote = await receive(c, { messageId: 'next', quote: { id: '42' } })
    assert.equal(quote.event.message[0].data.id, third.event.message_id)
  })
}

test('direct channel survives a fresh bridge and later group mentions, including a missing bot', async () => {
  const a = adapter('github', 'account')
  const b = adapter('telegram', 'account')
  const ctx = createMockContext([b, a])
  const { receive, invoke } = bridge(ctx)
  const privateRoute = { isDirect: true, channelId: 'inbox/abc', guildId: undefined }
  const { event } = await receive(a, privateRoute)
  const other = await receive(b, privateRoute)
  const group = await receive(a)
  assert.equal(group.event.user_id, event.user_id)
  assert.notEqual(other.event.user_id, event.user_id)
  assert.equal(event.group_id, undefined)
  const params = { user_id: event.user_id, message: 'hi' }
  assert.equal((await invoke('get_friend_msg_history', params)).messages.length, 1)
  const restarted = bridge(ctx)
  const sent = await restarted.invoke('send_private_msg', params)
  assert.equal(a.calls[0][1], 'inbox/abc')
  assert.equal(a.calls[0][4], undefined)
  await restarted.invoke('delete_msg', sent)
  assert.deepEqual(a.calls[1], ['delete', 'inbox/abc', 'same-outbound-id'])
  await restarted.invoke('send_group_msg', { group_id: group.event.group_id, message: 'hi' })
  assert.equal(a.calls[2][1], channel)
  ctx.bots.pop()
  await assert.rejects(restarted.invoke('send_private_msg', params), /unavailable/)
  await assert.rejects(restarted.invoke('delete_msg', sent), /unavailable/)
  assert.equal(b.calls.length, 0)
})

test('identity assignment preserves arbitrary strings, handles concurrent callers and probes occupied numbers', async () => {
  const bot = adapter('unknown', 'a:b')
  const ctx = createMockContext([bot])
  const values = ['0', '0001', '1', '-10043210', '9007199254740993123456', 'a:b/c#4', author, '用户'.repeat(180)]
  const ids = await Promise.all(values.map(id => encodeStringId(id, ctx)))
  assert.deepEqual(await Promise.all(ids.map(id => decodeStringId(id, ctx))), values)
  assert.equal(new Set(ids).size, values.length)
  const concurrent = await Promise.all(Array.from({ length: 30 }, () => encodeChannelId(channel, ctx)))
  assert.equal(new Set(concurrent).size, 1)
  assert.equal(ctx.tables.onebot_identity.length, values.length + 1)
  const reordered = createMockContext([bot])
  for (const id of values.slice().reverse()) assert.equal(await encodeStringId(id, reordered), ids[values.indexOf(id)])
  reordered.tables.onebot_identity.push({ key: 'occupied', numeric: String(concurrent[0]), kind: 'user', rawId: 'reserved' })
  const probed = await encodeChannelId(channel, reordered)
  assert.notEqual(probed, concurrent[0])
  assert.equal(await decodeChannelId(probed, reordered), channel)
  assert.equal(await encodeChannelId(channel, reordered), probed)
  assert.equal(await decodeStringId(concurrent[0], reordered), 'reserved')
  ctx.database.create = async () => { throw new Error('storage failure') }
  await assert.rejects(encodeStringId('new', ctx), /storage failure/)
})

test('request flags and legacy targets fail closed on ambiguity', async () => {
  const a = adapter('first', 'app')
  const b = adapter('second', 'app')
  const ctx = createMockContext([a, b])
  const { receive, invoke } = bridge(ctx)
  const group = await receive(b, { type: 'guild-member-request', messageId: 'request' })
  const friend = await receive(a, { type: 'friend-request', messageId: 'request' })
  await assert.rejects(invoke('set_group_add_request', { flag: friend.event.flag, approve: true }))
  await invoke('set_group_add_request', { flag: group.event.flag, approve: true, reason: 'ok' })
  await invoke('set_friend_add_request', { flag: friend.event.flag, approve: false, remark: 'no' })
  assert.deepEqual(b.calls, [['approve', 'request', true, 'ok']])
  assert.deepEqual(a.calls, [['friend', 'request', false, 'no']])
  ctx.tables.binding.push({ aid: 11, platform: 'first', pid: 'old' }, { aid: 11, platform: 'second', pid: 'old' })
  ctx.tables.bindingchannel.push({ aid: 12, channelId: 'repo' })
  ctx.tables.channel.push({ platform: 'second', assignee: 'app', guildId: 'repo', id: 'issue1' })
  await invoke('send_group_msg', { group_id: 12, message: 'ok' })
  assert.equal(b.calls[1][1], 'issue1')
  ctx.tables.channel.push({ platform: 'second', assignee: 'app', guildId: 'repo', id: 'issue2' })
  await assert.rejects(invoke('send_group_msg', { group_id: 12, message: 'no' }), /ambiguous/)
  await assert.rejects(invoke('send_private_msg', { user_id: 11, message: 'no' }), /ambiguous/)
})

test('proactive private messaging records the adapter-created channel for later actions', async () => {
  const bot = {
    ...adapter('unknown', 'app'),
    async createDirectChannel(userId) {
      assert.equal(userId, author)
      return { id: 'dm/0001' }
    },
    session(event) { return { event } },
  }
  const ctx = createMockContext([bot])
  const { invoke } = bridge(ctx)
  const [friend] = await invoke('get_friend_list')
  const sent = await invoke('send_private_msg', { user_id: friend.user_id, message: 'hello' })
  assert.equal(bot.calls[0][1], 'dm/0001')
  assert.equal(bot.calls[0][4].event.channel.type, 1)
  await invoke('delete_msg', sent)
  assert.deepEqual(bot.calls[1], ['delete', 'dm/0001', 'same-outbound-id'])
  const { receive } = bridge(ctx)
  const { event } = await receive(bot, { isDirect: true, channelId: 'dm/0001', guildId: undefined })
  assert.equal(event.user_id, friend.user_id)
})

test('an adapter exposing only private send receives the exact original user ID', async () => {
  const bot = adapter('custom', 'app')
  const ctx = createMockContext([bot])
  const { invoke } = bridge(ctx)
  const user_id = await encodeStringId(mention, ctx)
  const result = await invoke('send_private_msg', { user_id, message: 'ping' })
  assert.deepEqual(bot.calls[0].slice(0, 2), ['private', mention])
  assert.equal((await invoke('get_msg', result)).raw_message, 'ping')
  await assert.rejects(invoke('delete_msg', result), /Unknown message channel/)
})

test('virtual login ID is consistent across self mentions, member queries and the member list', async () => {
  const bot = {
    ...adapter('custom', 'bot:27'),
    async getGuildMemberList() {
      return { data: [{ user: { id: this.selfId, name: 'App' } }] }
    },
    async getGuildMember(guildId, userId) {
      assert.equal(guildId, 'org/repo')
      assert.equal(userId, this.selfId)
      return { user: { id: userId, name: 'App' } }
    },
  }
  const ctx = createMockContext([bot])
  const { receive, invoke } = bridge(ctx)
  const { event } = await receive(bot, { elements: [h.text('hey '), h.at(bot.selfId)] })
  const { group_id, self_id } = event
  assert.equal(event.message[1].data.qq, String(self_id))
  const member = await invoke('get_group_member_info', { group_id, user_id: self_id })
  assert.equal(member.nickname, 'App')
  assert.equal((await invoke('get_group_member_list', { group_id }))[0].user_id, self_id)
  assert.equal((await invoke('get_stranger_info', { user_id: self_id })).user_id, self_id)
})
