import test from 'node:test'
import assert from 'node:assert/strict'
import { h } from 'koishi'
import { EntityCache } from '../src/overflow/passive-reply-cache'
import { handleIdQuery } from '../src/overflow/id-query'
import { encodeChannelId, encodeStringId } from '../src/overflow/ids'
import { createMockContext } from './context'

function groupSession(...elements: h[]) {
  return {
    platform: 'custom', guildId: 'repo', channelId: 'issue/2', selfId: 'app', userId: 'sender',
    bot: { user: { id: 'bot-user' } },
    elements: [h.at('app'), h.text(' '), ...elements],
    event: { member: { roles: [{ id: 'admin' }] } },
  } as any
}

test('group query returns actual channel and the same ID as events', async () => {
  const ctx = createMockContext()
  const session = groupSession(h.text(' 群号 '))
  session.bot.getGuild = async id => ({ name: id === 'repo' ? '测试群' : '其他群' })
  const reply = await handleIdQuery(session, ctx, new EntityCache())
  const mapped = await encodeChannelId(session.channelId, ctx, session)
  assert.equal(reply.attrs.content, '群名：测试群\n频道 ID：issue/2\nOneBot 映射群号：' + mapped)
  session.bot.getGuild = async () => { throw new Error('no permission') }
  assert.match((await handleIdQuery(session, ctx, new EntityCache())).attrs.content, /群名：未知/)
})

test('owner can query the mentioned member even when Koishi strips both mentions', async () => {
  const ctx = createMockContext()
  const session = groupSession(h.at('target', { name: '昵称' }), h.text(' 查询'))
  session.stripped = { atSelf: true, content: '查询' }
  session.event.member.roles = ['owner']
  const reply = await handleIdQuery(session, ctx, new EntityCache())
  const mapped = await encodeStringId('target', ctx, session)
  assert.equal(reply.attrs.content, '名字：昵称\n用户 ID：target\nOneBot 映射用户号：' + mapped)
})

test('numeric or unknown roles and Koishi authority cannot grant access', async () => {
  for (const args of [[h.text('群号')], [h.at('target'), h.text('查询')]]) {
    for (const role of ['member', 'unknown', '2', '4', undefined]) {
      const session = groupSession(...args)
      session.event.member.roles = [role]
      session.user = { authority: 5 }
      const reply = await handleIdQuery(session, createMockContext(), new EntityCache())
      assert.equal(reply.attrs.content, '仅本群群主和管理员可以查询。')
    }
  }
})

test('cached names stay local to their channel and are emitted as plain text', async () => {
  const session = groupSession(h.text(' /查询 '), h.at('target'))
  const cache = new EntityCache()
  const ctx = createMockContext()
  const data = { ...session, userId: 'target', author: { nick: '<at type="all"/>' } }
  cache.recordSession({ ...data, platform: 'other' })
  assert.match((await handleIdQuery(session, ctx, cache)).attrs.content, /名字：未知/)
  cache.recordSession(data)
  const reply = await handleIdQuery(session, ctx, cache)
  assert.equal(reply.type, 'text')
  assert.match(reply.attrs.content, /名字：<at type="all"\/>/)
  assert.doesNotMatch(String(reply), /<at/)
})

test('multiple members, @all and bot mentions do not return a member ID', async () => {
  for (const targets of [[h.at('one'), h.at('two')], [h('at', { type: 'all' })], [h.at('app')], [h.at('bot-user')]]) {
    const reply = await handleIdQuery(groupSession(...targets, h.text('查询')), createMockContext(), new EntityCache())
    assert.match(reply.attrs.content, /只 @ 一位群成员/)
  }
})

test('private messages and unrelated commands pass through', async () => {
  const group = groupSession(h.text('群号'))
  for (const session of [
    { ...group, isDirect: true }, { ...group, elements: [h.text('群号')] },
    { ...group, elements: [h.at('other'), h.text('群号')] },
    groupSession(h.text('查询')), groupSession(h.text('查询天气')), groupSession(h.at('target'), h.text('查询积分')),
  ]) {
    assert.equal(await handleIdQuery(session, createMockContext(), new EntityCache()), undefined)
  }
})
