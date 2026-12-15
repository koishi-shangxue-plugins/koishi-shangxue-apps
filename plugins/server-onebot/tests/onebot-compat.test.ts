import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { h } from 'koishi'
import { MessageIdMapper, isPositiveInt32 } from '../src/overflow/message-id-mapper'
import { EntityCache, PassiveReplyCache } from '../src/overflow/passive-reply-cache'
import { decodeChannelId, decodeStringId, encodeChannelId, encodeStringId, resetFallbackIdMaps } from '../src/overflow/ids'
import { oneBotMessageToElements, parseCQCode, sessionToOneBotEvent } from '../src/overflow/messages'
import {
  buildQQMarkdownTextImageElements, escapeQQMarkdown, normalizeMediaUrl, normalizeQQMediaTextElements,
  shouldUseQQMarkdownLayout, supportsQQMarkdownImageAdapter,
} from '../src/overflow/media'
import { createMessageHandlers } from '../src/overflow/handlers/message'
import { createGroupHandlers } from '../src/overflow/handlers/group'
import { createUserHandlers } from '../src/overflow/handlers/user'
import { createSystemHandlers } from '../src/action/handlers/system'

function createMockContext(bots: any[] = []) {
  const tables: Record<string, any[]> = {
    binding: [],
    bindingchannel: [],
    channel: [],
    channelprivate: [],
  }

  const matchesQuery = (row: any, query: Record<string, any>) => {
    for (const [k, v] of Object.entries(query || {})) {
      if (row[k] !== v) return false
    }
    return true
  }

  const database = {
    async get(table: string, query: Record<string, any> = {}) {
      const rows = tables[table] || []
      return rows.filter(row => matchesQuery(row, query))
    },
    async create(table: string, row: any) {
      tables[table] ||= []
      tables[table].push(row)
      return row
    },
    async set(table: string, query: Record<string, any>, patch: Record<string, any>) {
      for (const row of tables[table] || []) {
        if (matchesQuery(row, query)) Object.assign(row, patch)
      }
    },
    async remove(table: string, query: Record<string, any>) {
      tables[table] = (tables[table] || []).filter(row => !matchesQuery(row, query))
    },
  }

  return {
    bots,
    database,
    tables,
    model: { extend() {} },
    on() {},
    middleware() {},
  } as any
}

test('Inbound QQ GROUP_AT_MESSAGE_CREATE maps message_id to int32, cleans @bot + leading spaces, and keeps @otherUser', async () => {
  resetFallbackIdMaps()
  const mapper = new MessageIdMapper()
  const ctx = createMockContext()

  const groupOpenId = '8E9F0A1B2C3D4E5F6A7B8C9D0E1F2A3B'
  const userOpenId = '9A8B7C6D5E4F3A2B1C0D9E8F7A6B5C4D'
  const otherOpenId = '11223344556677889900AABBCCDDEEFF'
  ctx.tables.binding.push({ pid: userOpenId, aid: 1001, platform: 'qq' })

  const session: any = {
    type: 'message',
    platform: 'qq',
    selfId: '102030405',
    userId: userOpenId,
    guildId: groupOpenId,
    channelId: groupOpenId,
    isDirect: false,
    messageId: 'ROBOT1.0_6ALApn.ABC123XYZ',
    timestamp: 1_700_000_000_123,
    elements: [
      h.at('102030405'),
      h.text('   /sw '),
      h.at(otherOpenId),
    ],
    content: '<at id="102030405"/>   /sw <at id="11223344556677889900AABBCCDDEEFF"/>',
    stripped: {
      atSelf: true,
      content: '/sw',
    },
    quote: {
      id: 'ROBOT1.0_QUOTED_999',
    },
    author: {
      name: 'Alice',
      nick: undefined,
      roles: [{ id: 'admin' }],
    },
  }

  const event = await sessionToOneBotEvent(session, ctx, '123456789', { messageIdMapper: mapper })
  assert.ok(event)

  // Strictly numeric types for Overflow Gson compatibility
  assert.equal(typeof event.message_id, 'number')
  assert.ok(isPositiveInt32(event.message_id))
  assert.equal(typeof event.self_id, 'number')
  assert.equal(event.self_id, 123456789)
  assert.equal(typeof event.user_id, 'number')
  assert.equal(event.user_id, 1001)
  assert.equal(typeof event.group_id, 'number')
  assert.equal(event.group_id, 1)
  assert.equal(event.time, 1_700_000_000)

  // Reverse mapping recovers exact QQ ROBOT1.0_ message ID
  assert.equal(mapper.toPlatform(event.message_id), 'ROBOT1.0_6ALApn.ABC123XYZ')

  // Sender has zero null/undefined string fields and proper role
  assert.equal(event.sender.user_id, 1001)
  assert.equal(event.sender.nickname, 'Alice')
  assert.equal(event.sender.card, '')
  assert.equal(event.sender.role, 'admin')
  assert.equal(event.sender.area, '')
  assert.equal(event.sender.title, '')

  // Message array: reply (int32) + cleaned text '/sw ' + preserved @otherUser
  assert.equal(event.message.length, 3)
  assert.equal(event.message[0].type, 'reply')
  assert.equal(typeof event.message[0].data.id, 'number')
  assert.ok(isPositiveInt32(event.message[0].data.id))
  assert.equal(mapper.toPlatform(event.message[0].data.id), 'ROBOT1.0_QUOTED_999')

  assert.equal(event.message[1].type, 'text')
  assert.equal(event.message[1].data.text, '/sw ')

  assert.equal(event.message[2].type, 'at')
  assert.match(String(event.message[2].data.qq), /^\d+$/)
  assert.equal(await decodeStringId(event.message[2].data.qq, ctx), otherOpenId)

  // Plain `@Bot /sw` without quote yields clean '/sw' in both message and raw_message
  const simpleSession = { ...session, quote: undefined, elements: [h.at('102030405'), h.text(' /sw')] }
  const simpleEvent = await sessionToOneBotEvent(simpleSession, ctx, '123456789', { messageIdMapper: mapper })
  assert.deepEqual(simpleEvent.message, [{ type: 'text', data: { text: '/sw' } }])
  assert.equal(simpleEvent.raw_message, '/sw')
})

test('QQ recall event maps message_id to int32 and encodes OpenIDs as numbers (never parseInt prefix)', async () => {
  resetFallbackIdMaps()
  const mapper = new MessageIdMapper()
  const ctx = createMockContext()

  // Deliberately starts with digits followed by hex so raw parseInt() would silently yield `98`!
  const hexUser = '98ABCDEF0123456789ABCDEF01234567'
  const hexGroup = '77FEDCBA9876543210FEDCBA98765432'
  ctx.tables.binding.push({ pid: hexUser, aid: 55, platform: 'qq' })

  const mapped = mapper.toNumeric('ROBOT1.0_recall_target')
  const recallEvent = await sessionToOneBotEvent({
    type: 'message-deleted',
    platform: 'qq',
    selfId: '102030405',
    userId: hexUser,
    operatorId: hexUser,
    guildId: hexGroup,
    channelId: hexGroup,
    messageId: 'ROBOT1.0_recall_target',
    isDirect: false,
    timestamp: 1_700_000_100_000,
  } as any, ctx, '123456789', { messageIdMapper: mapper })

  assert.equal(recallEvent.notice_type, 'group_recall')
  assert.equal(recallEvent.message_id, mapped)
  assert.equal(recallEvent.user_id, 55)
  assert.equal(recallEvent.operator_id, 55)
  assert.equal(typeof recallEvent.group_id, 'number')
  assert.notEqual(recallEvent.group_id, 77) // must NOT be corrupted by parseInt("77FE...")
})

test('Outbound send_group_msg auto-injects QQ passive reply session, increments msg_seq across replies, and returns int32 message_id', async () => {
  resetFallbackIdMaps()
  const mapper = new MessageIdMapper()
  const passiveCache = new PassiveReplyCache({ ttlMs: 290_000 })
  const sentCalls: Array<{ channelId: string; elements: any[]; options: any; seq: number }> = []
  let outSeq = 0

  // Mock QQBot whose sendMessage mimics @satorijs/adapter-qq QQMessageEncoder seq incrementing
  const mockQQBot: any = {
    platform: 'qq',
    selfId: '102030405',
    user: { id: '102030405', name: 'OfficialQQBot' },
    async sendMessage(channelId: string, elements: any[], _referrer: any, options?: any) {
      let seq = 0
      if (options?.session?.messageId) {
        options.session.seq = (options.session.seq || 0) + 1
        seq = options.session.seq
      }
      sentCalls.push({ channelId, elements, options, seq })
      return [`ROBOT1.0_OUT_${++outSeq}`]
    },
    async sendPrivateMessage(userId: string, elements: any[], _guildId: any, options?: any) {
      let seq = 0
      if (options?.session?.messageId) {
        options.session.seq = (options.session.seq || 0) + 1
        seq = options.session.seq
      }
      sentCalls.push({ channelId: `dm:${userId}`, elements, options, seq })
      return [`ROBOT1.0_DM_OUT_${++outSeq}`]
    },
  }

  const ctx = createMockContext([mockQQBot])
  const groupOpenId = 'GROUP_QQ_OFFICIAL_001'
  const userOpenId = 'USER_QQ_OFFICIAL_001'
  const encodedGroupId = await encodeChannelId(groupOpenId, ctx)
  ctx.tables.binding.push({ pid: userOpenId, aid: 77, platform: 'qq' })

  const inboundGroupSession: any = {
    type: 'message',
    platform: 'qq',
    selfId: '102030405',
    channelId: groupOpenId,
    guildId: groupOpenId,
    userId: userOpenId,
    messageId: 'ROBOT1.0_INBOUND_001',
    isDirect: false,
    timestamp: Date.now(),
    bot: mockQQBot,
  }
  passiveCache.record(inboundGroupSession)

  const handlers = createMessageHandlers(ctx, {
    selfId: '123456789',
    autoPassiveReply: true,
    messageIdMapper: mapper,
    passiveReplyCache: passiveCache,
  })

  // Reply 1: plain text (no explicit reply segment)
  const resp1 = await handlers.send_group_msg({
    group_id: encodedGroupId,
    message: [{ type: 'text', data: { text: 'First text reply' } }],
  }, { authorized: true, selfId: '123456789' })

  // Reply 2: base64 PNG image (consecutive reply to same trigger)
  const resp2 = await handlers.send_group_msg({
    group_id: encodedGroupId,
    message: [{ type: 'image', data: { file: 'base64://iVBORw0KGgo\r\nAAAANSUhEUg==' } }],
  }, { authorized: true, selfId: '123456789' })

  assert.equal(sentCalls.length, 2)
  assert.equal(sentCalls[0].channelId, groupOpenId)
  assert.equal(sentCalls[0].options?.session, inboundGroupSession)
  assert.equal(sentCalls[0].seq, 1)

  assert.equal(sentCalls[1].channelId, groupOpenId)
  assert.equal(sentCalls[1].options?.session, inboundGroupSession)
  assert.equal(sentCalls[1].seq, 2)
  assert.equal(sentCalls[1].elements[0].type, 'img')
  assert.equal(sentCalls[1].elements[0].attrs.src, 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==')

  // Returned message_ids are strictly positive int32 numbers and map back to ROBOT1.0_OUT_*
  assert.equal(typeof resp1.message_id, 'number')
  assert.ok(isPositiveInt32(resp1.message_id))
  assert.equal(mapper.toPlatform(resp1.message_id), 'ROBOT1.0_OUT_1')

  assert.equal(typeof resp2.message_id, 'number')
  assert.ok(isPositiveInt32(resp2.message_id))
  assert.equal(mapper.toPlatform(resp2.message_id), 'ROBOT1.0_OUT_2')

  // Private message passive reply injection
  const inboundDmSession: any = {
    type: 'message',
    platform: 'qq',
    selfId: '102030405',
    channelId: userOpenId,
    userId: userOpenId,
    messageId: 'ROBOT1.0_DM_IN_1',
    isDirect: true,
    timestamp: Date.now(),
    bot: mockQQBot,
  }
  passiveCache.record(inboundDmSession)

  const dmResp = await handlers.send_private_msg({
    user_id: 77,
    message: 'Private reply',
  }, { authorized: true, selfId: '123456789' })

  assert.equal(sentCalls.length, 3)
  assert.equal(sentCalls[2].channelId, `dm:${userOpenId}`)
  assert.equal(sentCalls[2].options?.session, inboundDmSession)
  assert.equal(sentCalls[2].seq, 1)
  assert.ok(isPositiveInt32(dmResp.message_id))

  // When autoPassiveReply is disabled, options.session must NOT be injected
  const disabledHandlers = createMessageHandlers(ctx, {
    selfId: '123456789',
    autoPassiveReply: false,
    messageIdMapper: mapper,
    passiveReplyCache: passiveCache,
  })
  await disabledHandlers.send_group_msg({
    group_id: encodedGroupId,
    message: 'Active message',
  }, { authorized: true, selfId: '123456789' })
  assert.equal(sentCalls[3].options, undefined)
})

test('Outbound reply segment restores platform messageId into h.quote and skips unrelated auto-injection', async () => {
  resetFallbackIdMaps()
  const mapper = new MessageIdMapper()
  const passiveCache = new PassiveReplyCache({ ttlMs: 290_000 })
  const calls: Array<{ elements: any[]; options: any }> = []

  const mockQQBot: any = {
    platform: 'qq',
    selfId: '102030405',
    async sendMessage(_channelId: string, elements: any[], _referrer: any, options?: any) {
      calls.push({ elements, options })
      return ['ROBOT1.0_QUOTE_SENT']
    },
  }

  const ctx = createMockContext([mockQQBot])
  const groupOpenId = 'GROUP_QQ_REPLY'
  const encodedGroupId = await encodeChannelId(groupOpenId, ctx)

  const oldMsgNumeric = mapper.toNumeric('ROBOT1.0_OLD_UNCACHED')
  const latestSession: any = {
    type: 'message',
    platform: 'qq',
    selfId: '102030405',
    channelId: groupOpenId,
    guildId: groupOpenId,
    messageId: 'ROBOT1.0_LATEST_99',
    isDirect: false,
    bot: mockQQBot,
  }
  const latestMsgNumeric = mapper.toNumeric('ROBOT1.0_LATEST_99')
  passiveCache.record(latestSession)

  const handlers = createMessageHandlers(ctx, {
    selfId: '123456789',
    autoPassiveReply: true,
    messageIdMapper: mapper,
    passiveReplyCache: passiveCache,
  })

  // Reply to an older uncached message -> converted to h.quote('ROBOT1.0_OLD_UNCACHED'), does NOT inject unrelated latestSession
  await handlers.send_group_msg({
    group_id: encodedGroupId,
    message: [
      { type: 'reply', data: { id: oldMsgNumeric } },
      { type: 'text', data: { text: 'quoting old msg' } },
    ],
  }, { authorized: true, selfId: '123456789' })

  assert.equal(calls[0].elements[0].type, 'quote')
  assert.equal(calls[0].elements[0].attrs.id, 'ROBOT1.0_OLD_UNCACHED')
  assert.equal(calls[0].options, undefined)

  // Reply to the cached message -> converted to h.quote('ROBOT1.0_LATEST_99') AND passes that exact session
  await handlers.send_group_msg({
    group_id: encodedGroupId,
    message: `[CQ:reply,id=${latestMsgNumeric}]quoting cached msg`,
  }, { authorized: true, selfId: '123456789' })

  assert.equal(calls[1].elements[0].type, 'quote')
  assert.equal(calls[1].elements[0].attrs.id, 'ROBOT1.0_LATEST_99')
  assert.equal(calls[1].elements[1].type, 'text')
  assert.equal(calls[1].elements[1].attrs.content, 'quoting cached msg')
  assert.equal(calls[1].options?.session, latestSession)
})

test('a reply cannot redirect a message across groups, private users or conversation types', async () => {
  const sent: string[] = []
  const bot = {
    platform: 'qq', selfId: '123456',
    async sendMessage(channelId: string) { sent.push(channelId); return ['sent'] },
    async sendPrivateMessage(userId: string) { sent.push(userId); return ['sent'] },
  }
  const ctx = createMockContext([bot])
  const messageIdMapper = new MessageIdMapper()
  const passiveReplyCache = new PassiveReplyCache()
  const config = { selfId: bot.selfId, messageIdMapper, passiveReplyCache }
  const handlers = createMessageHandlers(ctx, config)
  const client = { authorized: true, selfId: bot.selfId }
  const first = await encodeChannelId('GROUP_A', ctx)
  const second = await encodeChannelId('GROUP_B', ctx)
  const member = await encodeStringId('USER_A', ctx)
  const other = await encodeStringId('USER_B', ctx)
  const group = {
    type: 'message', platform: bot.platform, selfId: bot.selfId, bot,
    channelId: 'GROUP_A', guildId: 'GROUP_A', userId: 'USER_A', isDirect: false, messageId: 'GROUP_MSG',
  }
  const dm = { ...group, isDirect: true, channelId: 'private:USER_A', guildId: undefined, messageId: 'DM_MSG' }
  passiveReplyCache.record(group)
  passiveReplyCache.record(dm)
  const groupId = messageIdMapper.toNumeric(group.messageId)
  const dmId = messageIdMapper.toNumeric(dm.messageId)
  const quote = (id: number) => [{ type: 'reply', data: { id } }, { type: 'text', data: { text: 'test' } }]
  for (const params of [
    { group_id: second, message: quote(groupId) },
    { group_id: first, message: quote(dmId) },
    { user_id: member, message: quote(groupId) },
    { user_id: other, message: quote(dmId) },
    { group_id: second, message: '[CQ:reply,id=' + groupId + ']test' },
  ]) {
    await assert.rejects(handlers.send_msg(params, client), /different conversation/)
  }
  assert.deepEqual(sent, [])
  await handlers.send_group_msg({ group_id: first, message: quote(groupId) }, client)
  await handlers.send_private_msg({ user_id: member, message: quote(dmId) }, client)
  assert.deepEqual(sent, ['GROUP_A', 'USER_A'])

  // Metadata outlives the short-lived passive session, including for outbound broadcasts.
  passiveReplyCache.clear()
  messageIdMapper.updateMetadata(groupId, { channelId: 'GROUP_A', isDirect: false })
  await assert.rejects(handlers.send_group_msg({ group_id: second, message: quote(groupId) }, client), /different conversation/)
  assert.equal(sent.length, 2)
})

test('Overflow can resolve the original sender and group of a quoted QQ broadcast', async () => {
  resetFallbackIdMaps()
  const platformId = 'ROBOT1.0_BROADCAST'
  const bot: any = {
    platform: 'qq',
    selfId: '102030405',
    async sendMessage() { return [platformId] },
    messageReferences: {
      get: (channelId: string, id: string) => channelId === group && id === platformId ? 'REFIDX_123' : undefined,
    },
  }
  const ctx = createMockContext([bot])
  const config = { selfId: '123456789', messageIdMapper: new MessageIdMapper() }
  const client = { authorized: true, selfId: config.selfId }
  const handlers = createMessageHandlers(ctx, config)
  const login = await createUserHandlers(ctx, config).get_login_info({}, client)
  const group = 'GROUP_BROADCAST'
  const groupId = await encodeChannelId(group, ctx)
  const sent = await handlers.send_group_msg({ group_id: groupId, message: 'Steam broadcast' }, client)
  const session: any = {
    type: 'message', platform: bot.platform, selfId: bot.selfId, isDirect: false,
    channelId: group, guildId: group, userId: 'MEMBER', messageId: 'ROBOT1.0_COMMENT',
    quote: { id: platformId }, elements: [h.at(bot.selfId), h.text(' 备注 Alex')],
  }
  const event = await sessionToOneBotEvent(session, ctx, config.selfId, config)
  assert.deepEqual(event.message[0], { type: 'reply', data: { id: sent.message_id } })
  const params = { message_id: event.message[0].data.id }
  const original = await handlers.get_msg(params, client)
  assert.equal(original.group_id, groupId)
  assert.equal(original.sender.user_id, login.user_id)
  assert.equal(original.sender.user_id, event.self_id)
  assert.notEqual(original.sender.user_id, event.sender.user_id)

  // Simulate a reply after the adapter has forgotten the official ID.
  delete bot.messageReferences
  const delayed = await sessionToOneBotEvent({
    ...session, messageId: 'ROBOT1.0_DELAYED', quote: { id: 'REFIDX_123' },
  }, ctx, config.selfId, config)
  assert.equal(delayed.message[0].data.id, sent.message_id)
  const inline = await sessionToOneBotEvent({
    ...session, messageId: 'ROBOT1.0_INLINE', quote: undefined,
    elements: [h.quote('REFIDX_123'), h.text('查看订阅')],
  }, ctx, config.selfId, config)
  assert.equal(inline.message[0].data.id, sent.message_id)

  // A quote in a different context must not reassign the original group.
  await sessionToOneBotEvent({
    ...session, channelId: 'OTHER', guildId: 'OTHER', messageId: 'ROBOT1.0_OTHER',
  }, ctx, config.selfId, config)
  assert.equal((await handlers.get_msg(params, client)).group_id, groupId)

  // Adapters with getMessage expose their platform account, which can differ from self_id.
  bot.getMessage = async () => ({ id: platformId, user: { id: bot.selfId }, content: 'Steam broadcast' })
  assert.equal((await handlers.get_msg(params, client)).sender.user_id, login.user_id)
})

test('get_msg and delete_msg restore platform message_id + channelId and gracefully fallback without bot.getMessage', async () => {
  resetFallbackIdMaps()
  const mapper = new MessageIdMapper()
  const deletedArgs: Array<[string, string]> = []

  // QQBot in @satorijs/adapter-qq has deleteMessage(channelId, msgId) but NO getMessage
  const mockQQBot: any = {
    platform: 'qq',
    selfId: '102030405',
    async deleteMessage(channelId: string, messageId: string) {
      deletedArgs.push([channelId, messageId])
    },
  }

  const ctx = createMockContext([mockQQBot])
  const groupOpenId = 'GROUP_RECALL_TEST'
  const userOpenId = 'USER_RECALL_TEST'
  ctx.tables.binding.push({ pid: userOpenId, aid: 88, platform: 'qq' })

  const inboundEvent = await sessionToOneBotEvent({
    type: 'message',
    platform: 'qq',
    selfId: '102030405',
    channelId: groupOpenId,
    guildId: groupOpenId,
    userId: userOpenId,
    messageId: 'ROBOT1.0_GET_AND_DEL',
    isDirect: false,
    timestamp: 1_700_000_500_000,
    elements: [h.at('102030405'), h.text(' /ping')],
    author: { name: 'Bob', roles: [{ id: 'owner' }] },
  } as any, ctx, '123456789', { messageIdMapper: mapper })

  const handlers = createMessageHandlers(ctx, {
    selfId: '123456789',
    messageIdMapper: mapper,
  })

  // get_msg falls back cleanly to cached metadata when bot.getMessage does not exist
  const msgResp = await handlers.get_msg({ message_id: inboundEvent.message_id }, { authorized: true, selfId: '123456789' })
  assert.equal(msgResp.message_id, inboundEvent.message_id)
  assert.equal(msgResp.real_id, inboundEvent.message_id)
  assert.equal(msgResp.sender.user_id, 88)
  assert.equal(msgResp.sender.nickname, 'Bob')
  assert.equal(msgResp.sender.role, 'owner')
  assert.equal(msgResp.raw_message, '/ping')
  assert.equal(typeof msgResp.group_id, 'number')

  // delete_msg restores BOTH channelId and original ROBOT1.0_ messageId
  await handlers.delete_msg({ message_id: inboundEvent.message_id }, { authorized: true, selfId: '123456789' })
  assert.deepEqual(deletedArgs, [[groupOpenId, 'ROBOT1.0_GET_AND_DEL']])
})

test('Query APIs degrade gracefully on adapter-qq with numeric IDs and non-null string fields', async () => {
  resetFallbackIdMaps()
  const entityCache = new EntityCache()
  const restrictedQQBot: any = {
    platform: 'qq',
    selfId: '102030405',
    status: 1,
    user: { id: '102030405', name: 'MyOfficialBot' },
    async getGuild() {
      throw new Error('403 Forbidden: lack permission')
    },
    async getGuildMember() {
      throw new Error('403 Forbidden: lack permission')
    },
    // getGuildMemberList, getFriendList, getUser intentionally omitted (like real QQBot)
  }

  const ctx = createMockContext([restrictedQQBot])
  const groupOpenId = 'GROUP_QUERY_001'
  const userOpenId = 'USER_QUERY_001'
  ctx.tables.binding.push({ pid: userOpenId, aid: 303, platform: 'qq' })
  const groupNum = await encodeChannelId(groupOpenId, ctx)

  entityCache.recordSession({
    platform: 'qq',
    selfId: '102030405',
    guildId: groupOpenId,
    channelId: groupOpenId,
    userId: userOpenId,
    isDirect: false,
    timestamp: 1_700_000_000_000,
    author: { name: 'Charlie', nick: 'Chuck', roles: [{ id: 'admin' }] },
  })

  const config = {
    selfId: '123456789',
    overflowMode: true,
    selfname: 'FallbackBot',
    groupname: 'DefaultGroup',
    entityCache,
  }
  const userHandlers = createUserHandlers(ctx, config)
  const groupHandlers = createGroupHandlers(ctx, config)
  const systemHandlers = createSystemHandlers(ctx, config)

  // get_login_info
  const loginInfo = await userHandlers.get_login_info({}, { authorized: true, selfId: '123456789' })
  assert.equal(loginInfo.user_id, 123456789)
  assert.equal(typeof loginInfo.nickname, 'string')

  // get_friend_list degrades to []
  const friends = await userHandlers.get_friend_list({}, { authorized: true, selfId: '123456789' })
  assert.deepEqual(friends, [])

  // get_group_list includes bindingchannel + entityCache groups with numeric group_id
  const groups = await groupHandlers.get_group_list({}, { authorized: true, selfId: '123456789' })
  assert.equal(groups.length, 1)
  assert.equal(groups[0].group_id, groupNum)
  assert.equal(typeof groups[0].group_name, 'string')

  // get_group_info degrades gracefully on 403
  const groupInfo = await groupHandlers.get_group_info({ group_id: String(groupNum) }, { authorized: true, selfId: '123456789' })
  assert.equal(groupInfo.group_id, groupNum)
  assert.equal(typeof groupInfo.group_name, 'string')
  assert.equal(groupInfo.member_count, 0)

  // get_group_member_info degrades to cached member with numeric group_id & user_id
  const memberInfo = await groupHandlers.get_group_member_info(
    { group_id: groupNum, user_id: 303 },
    { authorized: true, selfId: '123456789' },
  )
  assert.equal(memberInfo.group_id, groupNum)
  assert.equal(memberInfo.user_id, 303)
  assert.equal(memberInfo.nickname, 'Charlie')
  assert.equal(memberInfo.card, 'Chuck')
  assert.equal(memberInfo.role, 'admin')
  assert.equal(memberInfo.title, '')

  // get_group_member_list degrades to cached seen members
  const memberList = await groupHandlers.get_group_member_list(
    { group_id: groupNum },
    { authorized: true, selfId: '123456789' },
  )
  assert.equal(memberList.length, 1)
  assert.equal(memberList[0].group_id, groupNum)
  assert.equal(memberList[0].user_id, 303)
  assert.equal(memberList[0].nickname, 'Charlie')

  // get_status with empty ctx.bots degrades safely instead of throwing
  const emptyCtx = createMockContext([])
  const emptySys = createSystemHandlers(emptyCtx, config)
  const status = await emptySys.get_status({}, { authorized: true })
  assert.equal(status.online, false)
  assert.equal(status.good, false)
})

test('Media URL normalization, CQ-code parsing, and non-QQ adapter compatibility', async () => {
  // Base64 MIME sniffing + CRLF stripping
  assert.equal(
    normalizeMediaUrl('base64://iVBORw0KGgo\nAAA=', 'image/png', true),
    'data:image/png;base64,iVBORw0KGgoAAA=',
  )
  assert.equal(
    normalizeMediaUrl('base64:///9j/4AAQ\r\nSkZJRg==', 'image/png', true),
    'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
  )
  assert.equal(
    normalizeMediaUrl('https://example.com/pic.png?a=1&b=2', 'image/png', true),
    'https://example.com/pic.png?a=1&b=2',
  )
  assert.equal(
    normalizeMediaUrl('file://C:\\Users\\test\\img.png', 'image/png', true),
    'file:///C:/Users/test/img.png',
  )
  assert.equal(
    normalizeMediaUrl('file:///C:\\Users\\Administrator\\Desktop\\overflow-1.0.3\\bilidownload\\thumb.jpg', 'image/png', true),
    'file:///C:/Users/Administrator/Desktop/overflow-1.0.3/bilidownload/thumb.jpg',
  )

  // CQ code preserves `=` inside URL query strings and base64 padding
  const cq = parseCQCode('[CQ:image,file=https://a.com/x.png?k=1&m=2]hello[CQ:image,file=base64://iVBORw0KGgo==]')
  assert.equal(cq.length, 3)
  assert.equal(cq[0].data.file, 'https://a.com/x.png?k=1&m=2')
  assert.equal(cq[1].data.text, 'hello')
  assert.equal(cq[2].data.file, 'base64://iVBORw0KGgo==')

  // auto_escape keeps CQ code as literal text
  const ctx = createMockContext()
  const escaped = await oneBotMessageToElements('[CQ:image,file=https://a.com/x.png]', ctx, { autoEscape: true })
  assert.equal(escaped.length, 1)
  assert.equal(escaped[0].type, 'text')
  assert.equal(escaped[0].attrs.content, '[CQ:image,file=https://a.com/x.png]')

  // Non-QQ adapter preserves <at> and numeric int32 messageId directly
  const mapper = new MessageIdMapper()
  const nonQQEvent = await sessionToOneBotEvent({
    type: 'message',
    platform: 'discord',
    selfId: '99999',
    userId: '54321',
    guildId: '11111',
    channelId: '11111',
    messageId: '987654',
    isDirect: false,
    timestamp: 1_700_000_000_000,
    elements: [h.at('99999'), h.text(' hi')],
    content: '<at id="99999"/> hi',
    author: { name: 'DiscordUser' },
  } as any, ctx, '123456789', { messageIdMapper: mapper })

  assert.equal(nonQQEvent.message_id, 987654)
  assert.equal(nonQQEvent.message[0].type, 'at')
  assert.equal(nonQQEvent.message[1].type, 'text')
  assert.equal(nonQQEvent.message[1].data.text, ' hi')
  assert.equal(await decodeChannelId(nonQQEvent.group_id, ctx), '11111')
})

test('Expired passive reply context is not injected and qqguild subchannel passive reply routes accurately', async () => {
  resetFallbackIdMaps()
  const mapper = new MessageIdMapper()
  const passiveCache = new PassiveReplyCache({ ttlMs: 100 })
  const calls: Array<{ channelId: string; options: any }> = []

  const mockGuildBot: any = {
    platform: 'qqguild',
    selfId: '900001',
    async sendMessage(channelId: string, _elements: any[], _referrer: any, options?: any) {
      calls.push({ channelId, options })
      return ['GUILD_MSG_OUT_1']
    },
  }

  const ctx = createMockContext([mockGuildBot])
  const guildId = 'GUILD_999'
  const subChannelId = 'SUBCHANNEL_123'
  const encodedGroupId = await encodeChannelId(guildId, ctx)

  const guildSession: any = {
    type: 'message',
    platform: 'qqguild',
    selfId: '900001',
    guildId,
    channelId: subChannelId,
    userId: 'GUILD_USER_1',
    messageId: 'GUILD_IN_001',
    isDirect: false,
    bot: mockGuildBot,
  }

  // Record with current timestamp -> HIT, routes to exact subchannel with session
  passiveCache.record(guildSession, Date.now())
  const handlers = createMessageHandlers(ctx, {
    selfId: '123456789',
    autoPassiveReply: true,
    messageIdMapper: mapper,
    passiveReplyCache: passiveCache,
  })

  const res1 = await handlers.send_group_msg({
    group_id: encodedGroupId,
    message: 'reply in subchannel',
  }, { authorized: true, selfId: '123456789' })

  assert.equal(calls[0].channelId, subChannelId)
  assert.equal(calls[0].options?.session, guildSession)
  assert.ok(isPositiveInt32(res1.message_id))

  // Record with expired timestamp (older than ttlMs=100ms) -> MISS, sends without passive session
  passiveCache.clear()
  passiveCache.record(guildSession, Date.now() - 500)

  await handlers.send_group_msg({
    group_id: encodedGroupId,
    message: 'after expiry',
  }, { authorized: true, selfId: '123456789' })

  assert.equal(calls[1].channelId, guildId)
  assert.equal(calls[1].options, undefined)
})

test('get_msg restores platform ID for adapters implementing getMessage and converts response IDs to int32/numeric', async () => {
  resetFallbackIdMaps()
  const mapper = new MessageIdMapper()
  const fetchedCalls: Array<[string, string]> = []

  const mockAdapterBot: any = {
    platform: 'qqguild',
    selfId: '900001',
    async getMessage(channelId: string, messageId: string) {
      fetchedCalls.push([channelId, messageId])
      return {
        id: messageId,
        content: 'hello from guild',
        elements: [h.text('hello from guild')],
        timestamp: 1_700_001_000_000,
        user: { id: 'GUILD_AUTHOR_1', name: 'GuildUser', nick: 'GU' },
        guild: { id: 'GUILD_555' },
        channel: { id: channelId, type: 0 },
      }
    },
  }

  const ctx = createMockContext([mockAdapterBot])
  ctx.tables.binding.push({ pid: 'GUILD_AUTHOR_1', aid: 404, platform: 'qqguild' })
  const mappedId = mapper.toNumeric('ROBOT1.0_GUILD_FETCH_1', {
    channelId: 'SUB_555',
    guildId: 'GUILD_555',
    platform: 'qqguild',
    selfId: '900001',
  })

  const handlers = createMessageHandlers(ctx, {
    selfId: '123456789',
    messageIdMapper: mapper,
  })

  const resp = await handlers.get_msg({ message_id: mappedId }, { authorized: true, selfId: '123456789' })
  assert.deepEqual(fetchedCalls, [['SUB_555', 'ROBOT1.0_GUILD_FETCH_1']])
  assert.equal(resp.message_id, mappedId)
  assert.equal(resp.real_id, mappedId)
  assert.equal(resp.sender.user_id, 404)
  assert.equal(resp.sender.nickname, 'GuildUser')
  assert.equal(resp.sender.card, 'GU')
  assert.equal(resp.time, 1_700_001_000)
  assert.equal(resp.raw_message, 'hello from guild')
  assert.equal(typeof resp.group_id, 'number')
})

test('QQ platform reorders single-image text+image messages to image-before-text for single-bubble delivery', async () => {
  resetFallbackIdMaps()
  const mapper = new MessageIdMapper()
  const passiveCache = new PassiveReplyCache({ ttlMs: 290_000 })
  const sentOnQQ: any[][] = []
  const sentOnGuild: any[][] = []

  const mockQQBot: any = {
    platform: 'qq',
    selfId: '102030405',
    async sendMessage(_channelId: string, elements: any[]) {
      sentOnQQ.push(elements)
      return ['ROBOT1.0_COMBINED_1']
    },
  }
  const mockGuildBot: any = {
    platform: 'qqguild',
    selfId: '900001',
    async sendMessage(_channelId: string, elements: any[]) {
      sentOnGuild.push(elements)
      return ['GUILD_SPLIT_1']
    },
  }

  // Unit check: SteamWatcherX style [text, newline, img] -> [img, trimmed text]
  const reordered = normalizeQQMediaTextElements([
    h.text('WASTED- 正在玩 OBS Studio'),
    h.text('\n'),
    h.image('data:image/png;base64,iVBORw0KGgo='),
  ])
  assert.equal(reordered.length, 2)
  assert.equal(reordered[0].type, 'img')
  assert.equal(reordered[1].type, 'text')
  assert.equal(reordered[1].attrs.content, 'WASTED- 正在玩 OBS Studio')

  // Preserves leading quote element before image and text
  const withQuote = normalizeQQMediaTextElements([
    h.quote('ROBOT1.0_ORIG'),
    h.text('caption\n'),
    h.image('https://example.com/a.png'),
  ])
  assert.deepEqual(withQuote.map(e => e.type), ['quote', 'img', 'text'])
  assert.equal(withQuote[2].attrs.content, 'caption')

  // Multi-image or video+text stays untouched
  const multiImg = [h.text('a'), h.image('https://example.com/1.png'), h.image('https://example.com/2.png')]
  assert.deepEqual(normalizeQQMediaTextElements(multiImg), multiImg)
  const withVideo = [h.text('a'), h.video('https://example.com/v.mp4')]
  assert.deepEqual(normalizeQQMediaTextElements(withVideo), withVideo)

  // Integration check through send_group_msg on qq (explicit media layout) vs qqguild
  const ctxQQ = createMockContext([mockQQBot])
  const groupQQ = await encodeChannelId('GROUP_STEAM_1', ctxQQ)
  const handlersQQ = createMessageHandlers(ctxQQ, {
    selfId: '123456789',
    qqTextImageLayout: 'media',
    messageIdMapper: mapper,
    passiveReplyCache: passiveCache,
  })
  await handlersQQ.send_group_msg({
    group_id: groupQQ,
    message: [
      { type: 'text', data: { text: 'WASTED- 正在玩 OBS Studio\n' } },
      { type: 'image', data: { file: 'base64://iVBORw0KGgo=' } },
    ],
  }, { authorized: true, selfId: '123456789' })
  assert.equal(sentOnQQ.length, 1)
  assert.deepEqual(sentOnQQ[0].map(e => e.type), ['img', 'text'])
  assert.equal(sentOnQQ[0][1].attrs.content, 'WASTED- 正在玩 OBS Studio')

  // qqguild uses text-before-image and must NOT reorder
  const ctxGuild = createMockContext([mockGuildBot])
  const groupGuild = await encodeChannelId('GUILD_STEAM_1', ctxGuild)
  const handlersGuild = createMessageHandlers(ctxGuild, {
    selfId: '123456789',
    qqTextImageLayout: 'media',
    messageIdMapper: mapper,
    passiveReplyCache: passiveCache,
  })
  await handlersGuild.send_group_msg({
    group_id: groupGuild,
    message: [
      { type: 'text', data: { text: 'WASTED- 正在玩 OBS Studio\n' } },
      { type: 'image', data: { file: 'base64://iVBORw0KGgo=' } },
    ],
  }, { authorized: true, selfId: '123456789' })
  assert.equal(sentOnGuild.length, 1)
  assert.deepEqual(sentOnGuild[0].map(e => e.type), ['text', 'img'])
})

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

test('QQ markdown layout preserves plugin order (text-first -> markdown, image-first -> native media, mixed -> exact order)', async () => {
  resetFallbackIdMaps()
  const tmpDir = mkdtempSync(join(tmpdir(), 'onebot-md-test-'))
  try {
    const pngPath = join(tmpDir, 'steam-card.png')
    writeFileSync(pngPath, Buffer.from(TINY_PNG_BASE64, 'base64'))
    const fileUrl = pathToFileURL(pngPath).href

    // 1. Image-before-text (single image): keep native msg_type:7 without Markdown
    assert.equal(
      shouldUseQQMarkdownLayout([h.image(fileUrl), h.text('图片在上，文字在下')]),
      false,
    )
    // Pure text / pure image: never Markdown
    assert.equal(shouldUseQQMarkdownLayout([h.text('only text')]), false)
    assert.equal(shouldUseQQMarkdownLayout([h.image(fileUrl)]), false)

    // 2. Text-before-image (SteamWatcherX style): use Markdown with local file:// converted to data URI
    assert.equal(
      shouldUseQQMarkdownLayout([h.text('WASTED- 正在玩 OBS Studio\n'), h.image(fileUrl)]),
      true,
    )
    const builtTextFirst = await buildQQMarkdownTextImageElements([
      h.quote('ROBOT1.0_QUOTE_1'),
      h.text('WASTED- 正在玩 OBS Studio\n'),
      h.image(fileUrl),
    ])
    assert.ok(builtTextFirst)
    assert.deepEqual(builtTextFirst.map(e => e.type), ['quote', 'markdown'])
    assert.equal(builtTextFirst[0].attrs.id, 'ROBOT1.0_QUOTE_1')
    assert.deepEqual(builtTextFirst[1].children.map((c: any) => c.type), ['text', 'img'])
    assert.equal(builtTextFirst[1].children[0].attrs.content, `${escapeQQMarkdown('WASTED- 正在玩 OBS Studio')}\n`)
    assert.equal(builtTextFirst[1].children[1].attrs.src, `data:image/png;base64,${TINY_PNG_BASE64}`)

    // 3. Interleaved text -> img -> text -> img keeps exact plugin order
    const builtMixed = await buildQQMarkdownTextImageElements([
      h.text('第一行'),
      h.image(fileUrl),
      h.text('中间说明'),
      h.image(`data:image/png;base64,${TINY_PNG_BASE64}`),
    ])
    assert.ok(builtMixed)
    assert.equal(builtMixed.length, 1)
    assert.equal(builtMixed[0].type, 'markdown')
    assert.deepEqual(builtMixed[0].children.map((c: any) => c.type), ['text', 'img', 'text', 'img'])
    assert.equal(builtMixed[0].children[0].attrs.content, '第一行\n')
    assert.equal(builtMixed[0].children[2].attrs.content, '\n中间说明\n')

    // 4. End-to-end send_group_msg with adapter-qq-crack style bot
    const sentPayloads: any[][] = []
    class CrackMessageEncoder {
      appendMarkdown() {}
      async renderMarkdownDataImages() { return false }
    }
    class CrackQQBot {
      static MessageEncoder = CrackMessageEncoder
      platform = 'qq'
      selfId = '7064422950'
      async sendMessage(_channelId: string, elements: any[]) {
        sentPayloads.push(elements)
        return [`ROBOT1.0_MD_${sentPayloads.length}`]
      }
    }

    const crackBot = new CrackQQBot()
    assert.equal(supportsQQMarkdownImageAdapter(crackBot), true)

    const ctx = createMockContext([crackBot])
    const groupId = await encodeChannelId('GROUP_MD_1', ctx)
    const handlers = createMessageHandlers(ctx, {
      selfId: '123456789',
      qqTextImageLayout: 'markdown',
      messageIdMapper: new MessageIdMapper(),
      passiveReplyCache: new PassiveReplyCache({ ttlMs: 290_000 }),
    })

    // Case A: text before image -> sent as <markdown> (text above image)
    await handlers.send_group_msg({
      group_id: groupId,
      message: [
        { type: 'text', data: { text: 'WASTED- 正在玩 OBS Studio\n' } },
        { type: 'image', data: { file: fileUrl } },
      ],
    }, { authorized: true, selfId: '123456789' })
    assert.equal(sentPayloads.length, 1)
    assert.equal(sentPayloads[0].length, 1)
    assert.equal(sentPayloads[0][0].type, 'markdown')
    assert.deepEqual(sentPayloads[0][0].children.map((c: any) => c.type), ['text', 'img'])

    // Case B: image before text -> sent natively as [img, text] without Markdown
    await handlers.send_group_msg({
      group_id: groupId,
      message: [
        { type: 'image', data: { file: fileUrl } },
        { type: 'text', data: { text: '图片在上文字在下' } },
      ],
    }, { authorized: true, selfId: '123456789' })
    assert.equal(sentPayloads.length, 2)
    assert.deepEqual(sentPayloads[1].map(e => e.type), ['img', 'text'])
    assert.equal(sentPayloads[1][1].attrs.content, '图片在上文字在下')
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('QQ markdown layout falls back cleanly to msg_type:7 on failure or standard @satorijs/adapter-qq', async () => {
  resetFallbackIdMaps()
  const dataUri = `base64://${TINY_PNG_BASE64}`

  // 1. Markdown send failure triggers automatic fallback to msg_type:7 [img, text]
  const attempts: any[][] = []
  const failingMarkdownBot: any = {
    platform: 'qq',
    selfId: '7064422951',
    async sendMessage(_channelId: string, elements: any[]) {
      attempts.push(elements)
      if (elements.some(el => el.type === 'markdown')) {
        const err: any = new Error('')
        err.errors = [new Error('QQ 消息发送失败 [40034005] markdown not allowed')]
        throw err
      }
      return ['ROBOT1.0_FALLBACK_OK']
    },
  }
  const ctxFail = createMockContext([failingMarkdownBot])
  const groupFail = await encodeChannelId('GROUP_MD_FALLBACK', ctxFail)
  const handlersFail = createMessageHandlers(ctxFail, {
    selfId: '123456789',
    qqTextImageLayout: 'markdown',
    messageIdMapper: new MessageIdMapper(),
    passiveReplyCache: new PassiveReplyCache({ ttlMs: 290_000 }),
  })

  const res = await handlersFail.send_group_msg({
    group_id: groupFail,
    message: [
      { type: 'text', data: { text: 'WASTED- 正在玩 OBS Studio\n' } },
      { type: 'image', data: { file: dataUri } },
    ],
  }, { authorized: true, selfId: '123456789' })
  assert.ok(isPositiveInt32(res.message_id))
  assert.equal(attempts.length, 2)
  assert.equal(attempts[0][0].type, 'markdown')
  assert.deepEqual(attempts[1].map(e => e.type), ['img', 'text'])
  assert.equal(attempts[1][1].attrs.content, 'WASTED- 正在玩 OBS Studio')

  // 2. Standard @satorijs/adapter-qq (no renderMarkdownDataImages) skips <markdown> directly
  const stdSent: any[][] = []
  class OfficialQQEncoder {
    ensureMarkdown() {}
  }
  class OfficialQQBot {
    static MessageEncoder = OfficialQQEncoder
    platform = 'qq'
    selfId = '7064422952'
    async sendMessage(_channelId: string, elements: any[]) {
      stdSent.push(elements)
      return ['ROBOT1.0_OFFICIAL_OK']
    }
  }
  const officialBot = new OfficialQQBot()
  assert.equal(supportsQQMarkdownImageAdapter(officialBot), false)

  const ctxStd = createMockContext([officialBot])
  const groupStd = await encodeChannelId('GROUP_MD_STD', ctxStd)
  const handlersStd = createMessageHandlers(ctxStd, {
    selfId: '123456789',
    qqTextImageLayout: 'markdown',
    messageIdMapper: new MessageIdMapper(),
    passiveReplyCache: new PassiveReplyCache({ ttlMs: 290_000 }),
  })
  await handlersStd.send_group_msg({
    group_id: groupStd,
    message: [
      { type: 'text', data: { text: 'WASTED- 正在玩 OBS Studio\n' } },
      { type: 'image', data: { file: dataUri } },
    ],
  }, { authorized: true, selfId: '123456789' })
  assert.equal(stdSent.length, 1)
  assert.deepEqual(stdSent[0].map(e => e.type), ['img', 'text'])

  // 3. Explicit 'original' mode leaves elements untouched
  const origSent: any[][] = []
  const origBot: any = {
    platform: 'qq',
    selfId: '7064422953',
    async sendMessage(_channelId: string, elements: any[]) {
      origSent.push(elements)
      return ['ROBOT1.0_ORIG_OK']
    },
  }
  const ctxOrig = createMockContext([origBot])
  const groupOrig = await encodeChannelId('GROUP_MD_ORIG', ctxOrig)
  const handlersOrig = createMessageHandlers(ctxOrig, {
    selfId: '123456789',
    qqTextImageLayout: 'original',
    messageIdMapper: new MessageIdMapper(),
    passiveReplyCache: new PassiveReplyCache({ ttlMs: 290_000 }),
  })
  await handlersOrig.send_group_msg({
    group_id: groupOrig,
    message: [
      { type: 'text', data: { text: 'Hello\n' } },
      { type: 'image', data: { file: dataUri } },
    ],
  }, { authorized: true, selfId: '123456789' })
  assert.equal(origSent.length, 1)
  assert.deepEqual(origSent[0].map(e => e.type), ['text', 'img'])
})
