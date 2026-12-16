import test from 'node:test'
import assert from 'node:assert/strict'
import { h } from 'koishi'
import { EntityCache } from '../src/overflow/passive-reply-cache'
import { handleQQIdQuery } from '../src/overflow/qq-id-query'

function groupSession(...elements: h[]) {
  return {
    platform: 'qq', guildId: 'GROUP', selfId: 'app', userId: 'sender',
    bot: { user: { id: 'app' }, selfOpenid: 'bot-openid' },
    elements: [h.at('app'), h.text(' '), ...elements],
    event: {
      _data: { d: { author: { member_role: 'admin' } } },
    },
  } as any
}

const ctx: any = {
  database: {
    async get(table, query) {
      assert.equal(table, 'bindingchannel')
      assert.deepEqual(query, { channelId: 'GROUP' })
      return [{ aid: 42 }]
    },
  },
}

test('group query returns the QQ group name, original OpenID and existing OneBot mapping', async () => {
  const session = groupSession(h.text(' 群号 '))
  session.bot.getGuild = async id => ({ name: id === 'GROUP' ? '测试群' : '其他群' })
  const reply = await handleQQIdQuery(session, ctx, new EntityCache())
  assert.equal(reply.attrs.content, '群名：测试群\n群 OpenID：GROUP\nOneBot 映射群号：42')

  session.bot.getGuild = async () => { throw new Error('no permission') }
  const fallback = await handleQQIdQuery(session, ctx, new EntityCache())
  assert.equal(fallback.attrs.content, '群名：未知\n群 OpenID：GROUP\nOneBot 映射群号：42')
})

test('owner can query the mentioned member even when Koishi strips both mentions', async () => {
  const session = groupSession(h.at('target'), h.text(' 查询'))
  session.stripped = { atSelf: true, content: '查询' }
  session.event._data.d = {
    author: { member_role: 'owner' },
    mentions: [
      { id: 'bot-openid', is_you: true },
      { id: 'target', username: '昵称', member_nickname: '群名片', member_openid: 'MEMBER' },
    ],
  }
  const reply = await handleQQIdQuery(session, ctx, new EntityCache())
  assert.equal(reply.attrs.content, '名字：群名片\nOpenID：MEMBER')
})

test('both commands reject ordinary or unknown senders regardless of target role or Koishi authority', async () => {
  for (const args of [[h.text('群号')], [h.at('target'), h.text('查询')]]) {
    for (const role of ['member', 'unknown', undefined]) {
      const session = groupSession(...args)
      session.event._data.d.author.member_role = role
      session.event._data.d.mentions = [{ id: 'target', member_role: 'owner' }]
      session.user = { authority: 5 }
      if (role === 'member') session.event.member = { roles: [{ id: 'admin' }] }
      let lookedUp = false
      session.bot.getGuild = async () => { lookedUp = true }
      const reply = await handleQQIdQuery(session, ctx, new EntityCache())
      assert.equal(reply.attrs.content, '仅本群群主和管理员可以查询。')
      assert.equal(lookedUp, false)
    }
  }
})

test('Koishi group roles and current group cached names work when raw mentions are unavailable', async () => {
  const session = groupSession(h.text(' /查询 '), h.at('target'))
  session.event = { member: { roles: [{ id: 'admin' }] } }
  const cache = new EntityCache()
  cache.recordSession({ guildId: 'OTHER', userId: 'target', author: { nick: '其他群成员名' } })
  const unknown = await handleQQIdQuery(session, ctx, cache)
  assert.equal(unknown.attrs.content, '名字：未知\nOpenID：target')
  cache.recordSession({ guildId: 'GROUP', userId: 'target', author: { nick: '<at type="all"/>' } })
  const reply = await handleQQIdQuery(session, ctx, cache)
  assert.equal(reply.type, 'text')
  assert.equal(reply.attrs.content, '名字：<at type="all"/>\nOpenID：target')
  assert.doesNotMatch(String(reply), /<at/)
})

test('multiple members, @all and bot mentions do not return a member ID', async () => {
  for (const targets of [[h.at('one'), h.at('two')], [h('at', { type: 'all' })], [h.at('app')], [h.at('bot-openid')]]) {
    const reply = await handleQQIdQuery(groupSession(...targets, h.text('查询')), ctx, new EntityCache())
    assert.match(reply.attrs.content, /只 @ 一位群成员/)
  }
})

test('other platforms, private messages and unrelated commands pass through', async () => {
  const group = groupSession(h.text('群号'))
  for (const session of [
    { ...group, platform: 'onebot' }, { ...group, platform: 'qqguild' }, { ...group, isDirect: true },
    { ...group, elements: [h.text('群号')] }, { ...group, elements: [h.at('other'), h.text('群号')] },
    groupSession(h.text('查询')), groupSession(h.text('查询天气')), groupSession(h.at('target'), h.text('查询积分')),
  ]) {
    assert.equal(await handleQQIdQuery(session, ctx, new EntityCache()), undefined)
  }
})
