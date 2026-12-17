import { createMockContext } from './context'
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
  const mock = createMockContext()
  mock.tables.channel.push({ id: 'GROUP', guildId: 'GROUP', platform: 'qq', assignee: '123456' })
  mock.tables.bindingchannel.push({ aid: 42, channelId: 'GROUP' })
  mock.tables.binding.push({ aid: 11, pid: 'MEMBER', platform: 'qq' })
  ctx.provide('database', mock.database)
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
      event: { member: { roles: [{ id: 'admin' }] } },
      stripped: { atSelf: true, content: '群号' },
    }, () => 'next')
    await setImmediate()
    return result
  }
  return { config, service, receive, calls, frames }
}

test('default mode uses numeric IDs and CQ literals, resolving legacy IDs for group operations', async t => {
  const { service, config, frames, receive, calls } = await startService()
  t.after(() => service.stop())
  assert.equal(config.overflowMode, false)
  assert.deepEqual(frames, [])
  const sent = await service.invoke('send_group_msg', { group_id: 42, message: '[CQ:face,id=1]' })
  assert.equal(typeof sent.message_id, 'number')
  await service.invoke('set_group_ban', { group_id: 42, user_id: 11, duration: 60 })
  await assert.rejects(service.invoke('set_group_add_request', { flag: 'flag', approve: true }))
  assert.deepEqual(calls, [['send', 'GROUP', 'text'], ['mute', 'GROUP', 'MEMBER', 60000]])
  assert.equal(await receive(), 'next')
  assert.equal(typeof frames[0].message_id, 'number')
  const history = await service.invoke('get_group_msg_history', { group_id: 42 })
  assert.equal(history.messages[0].message_id, frames[0].message_id)
})

test('Overflow mode shares mappings with history and still forwards ID commands by default', async t => {
  const { service, config, frames, receive, calls } = await startService({ overflowMode: true })
  t.after(() => service.stop())
  assert.equal(config.idQueries, false)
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
  assert.equal((await oneBotMessageToElements('[CQ:face,id=1]', new Context()))[0].type, 'text')
  service.registerAction('custom', async () => 'ok')
  assert.equal(await service.invoke('custom'), 'ok')
})

test('ID queries require explicit opt-in and work independently of Overflow', async t => {
  const standard = await startService({ overflowMode: false, idQueries: true })
  t.after(() => standard.service.stop())
  assert.match((await standard.receive()).attrs.content, /频道 ID：GROUP/)
  const enabled = await startService({ overflowMode: true, idQueries: true })
  t.after(() => enabled.service.stop())
  assert.match((await enabled.receive()).attrs.content, /频道 ID：GROUP/)
  assert.equal(enabled.frames.length, 1)
  assert.deepEqual(enabled.service.getActions(), standard.service.getActions())
})
