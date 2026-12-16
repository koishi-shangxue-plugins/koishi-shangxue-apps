import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Context, h } from 'koishi'
import { WebSocket } from 'ws'
import { Config, OneBotService, oneBotMessageToElements } from '../src'

// Exercise the plugin boundary with real Koishi service and schema code. No live adapter or network.
async function startService(options: Partial<Config> = {}) {
  const ctx = new Context()
  const frames: any[] = []
  const calls: any[][] = []
  const clients = new Set()
  let connect: Function
  let dispatch: Function
  ctx.provide('server', {
    ws(_path, callback) {
      connect = callback
      return { clients }
    },
  } as any)
  ctx.provide('database', {
    async get(table) {
      if (table === 'bindingchannel') return [{ aid: 42, channelId: 'GROUP' }]
      if (table === 'binding') return [{ aid: 11, pid: 'MEMBER' }]
      return []
    },
  } as any)
  const bot = {
    platform: 'qq', selfId: '123456',
    async sendMessage(channel, elements) {
      calls.push(['send', channel, elements[0].type])
      return ['ROBOT1.0_OUT']
    },
    async muteGuildMember(...args) { calls.push(['mute', ...args]) },
    async handleGuildMemberRequest(...args) { calls.push(['approve', ...args]) },
  }
  ctx.bots.push(bot as any)
  const config = Config({
    selfId: bot.selfId, enabledWs: true, enabledWsReverse: false, statuscommand: false, loggerinfo: false,
    heartbeat: { enabled: false, interval: 5000 }, ...options,
  })
  const service = new OneBotService(ctx, config)
  ctx.middleware = ((fn) => { dispatch = fn }) as any
  await service.start()
  const socket = {
    readyState: WebSocket.OPEN,
    send(data) { frames.push(JSON.parse(data)) },
    on() {},
    close() {},
  }
  clients.add(socket)
  await connect(socket, { headers: {} })
  const receive = async () => {
    const result = await dispatch({
      type: 'message', platform: bot.platform, selfId: bot.selfId, bot,
      channelId: 'GROUP', guildId: 'GROUP', userId: 'MEMBER', isDirect: false,
      messageId: 'ROBOT1.0_IN', elements: [h.at(bot.selfId), h.text(' 群号')],
      event: { _data: { d: { author: { member_role: 'admin' } } } },
      stripped: { atSelf: true, content: '群号' },
    }, () => 'next')
    await setImmediate()
    return result
  }
  return { config, service, receive, calls, frames }
}

test('old configs keep the original wire format, CQ literals, history and group operations', async t => {
  const { service, config, frames, receive, calls } = await startService()
  t.after(() => service.stop())
  assert.equal(config.overflowMode, false)
  assert.deepEqual(frames, [])
  const sent = await service.invoke('send_group_msg', { group_id: 42, message: '[CQ:face,id=1]' })
  assert.equal(sent.message_id, 'ROBOT1.0_OUT')
  await service.invoke('set_group_ban', { group_id: 42, user_id: 11, duration: 60 })
  await service.invoke('set_group_add_request', { flag: 'flag', approve: true })
  assert.deepEqual(calls, [['send', 'GROUP', 'text'], ['mute', '42', '11', 60]])
  assert.equal(await receive(), 'next')
  assert.equal(frames[0].message_id, 'ROBOT1.0_IN')
  const history = await service.invoke('get_group_msg_history', { group_id: 42 })
  assert.equal(history.messages[0].message_id, 'ROBOT1.0_IN')
})

test('Overflow mode shares mappings with history and still forwards OpenID commands by default', async t => {
  const { service, config, frames, receive, calls } = await startService({ overflowMode: true })
  t.after(() => service.stop())
  assert.equal(config.qqIdQueries, false)
  assert.equal(frames[0].meta_event_type, 'lifecycle')
  assert.equal(frames[0].sub_type, 'connect')
  const sent = await service.invoke('send_group_msg', { group_id: 42, message: '[CQ:face,id=1]' })
  assert.equal(typeof sent.message_id, 'number')
  await service.invoke('send_group_msg', { group_id: 42, message: '[CQ:face,id=1]', auto_escape: true })
  assert.deepEqual(calls, [['send', 'GROUP', 'face'], ['send', 'GROUP', 'text']])
  assert.equal(await receive(), 'next')
  assert.equal(typeof frames[1].message_id, 'number')
  const history = await service.invoke('get_group_msg_history', { group_id: '42' })
  assert.equal(history.messages[0].message_id, frames[1].message_id)
  assert.equal((await oneBotMessageToElements('[CQ:face,id=1]', {}))[0].type, 'text')
  service.registerAction('custom', async () => 'ok')
  assert.equal(await service.invoke('custom'), 'ok')
})

test('OpenID queries require both the Overflow switch and explicit query opt-in', async t => {
  const standard = await startService({ overflowMode: false, qqIdQueries: true })
  t.after(() => standard.service.stop())
  assert.equal(await standard.receive(), 'next')
  const enabled = await startService({ overflowMode: true, qqIdQueries: true })
  t.after(() => enabled.service.stop())
  assert.match((await enabled.receive()).attrs.content, /群 OpenID：GROUP/)
  assert.equal(enabled.frames.length, 1)
  assert.deepEqual(enabled.service.getActions(), standard.service.getActions())
})
