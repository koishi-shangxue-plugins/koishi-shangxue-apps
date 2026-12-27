import type { Context } from 'koishi'
import { requireBot } from '../bot-finder'
import { conversationKey, encodeStringId, type Route } from '../overflow/ids'
import type { MessageIdMapper } from '../overflow/message-id-mapper'
import { elementsToOneBotMessage, forwardSegment, parseCQCode, toUnixSeconds } from '../overflow/messages'
import type { OneBotMessage } from '../types'
import { nativeApi } from './native'

type Item = Record<string, unknown>

function object(value: unknown): Item {
  return value && typeof value === 'object' ? value as Item : {}
}

function segments(value: unknown): OneBotMessage[] {
  if (typeof value === 'string' && value) return parseCQCode(value)
  if (Array.isArray(value) && value.length && value.every(item => typeof item?.type === 'string' && item.data)) return value
  throw new Error('Missing forward node content')
}

// 提前展开引用，避免原消息过期后已发送的转发也无法读取。
export async function expandNodes(ctx: Context, mapper: MessageIdMapper, route: Route, loginId: number, nodes: OneBotMessage[]) {
  const bot = requireBot(ctx, route)
  const result: OneBotMessage[] = []
  for (const node of nodes) {
    const data = node.data
    if (node.type !== 'node' || data?.content != null) {
      result.push(node)
      continue
    }
    const entry = mapper.getEntry(data?.id)
    const meta = entry?.meta
    if (!meta || meta.requestType || meta.forwardResource || conversationKey(meta) !== conversationKey(route)) {
      throw new Error('Invalid or expired forward node reference')
    }
    let content = meta.message
    let uin = meta.sender?.user_id
    let name = meta.sender?.nickname
    let time = meta.timestamp
    if (!content?.length && route.channelId && bot.getMessage) {
      const message = await bot.getMessage(route.channelId, entry.platformId)
      if (message?.elements?.length) {
        content = await elementsToOneBotMessage(message.elements, ctx, route.platform, {
          route, loginId, selfId: bot.selfId, botUserId: bot.user?.id, messageIdMapper: mapper,
        })
      } else if (message?.content) {
        content = [{ type: 'text', data: { text: message.content } }]
      }
      if (message?.user?.id) {
        const id = message.user.id
        uin = id === bot.selfId ? loginId : await encodeStringId(id, ctx, route)
        name = message.user.name || message.user.nick || name
      }
      time = toUnixSeconds(message?.timestamp ?? time)
    }
    if (!content?.length) throw new Error('Referenced message is unavailable')
    result.push({ type: 'node', data: { uin, name, time, content } })
  }
  return result
}

export async function readForward(ctx: Context, mapper: MessageIdMapper, loginId: number, id: string | number) {
  const entry = mapper.getEntry(id)
  const meta = entry?.meta
  if (!meta?.platform || !meta.selfId || meta.requestType) throw new Error('Unknown or expired forward ID')
  const route: Route = {
    platform: meta.platform, selfId: meta.selfId, channelId: meta.channelId,
    guildId: meta.guildId, isDirect: meta.isDirect, userId: meta.userId,
  }
  const nodes = meta.message?.filter(segment => segment.type === 'node')
  if (nodes?.length) {
    return { messages: nodes.map(({ data }) => ({
      sender: { user_id: data.uin ?? data.user_id ?? loginId, nickname: data.name ?? data.nickname ?? meta.sender?.nickname },
      time: toUnixSeconds(data.time ?? meta.timestamp),
      content: typeof data.content === 'string' ? data.content : segments(data.content),
    })) }
  }

  // OneBot 适配器直接返回数组，部分实现保留 messages 外层对象。
  const forward = meta.message?.find(item => item.type === 'forward')
  const resource = meta.forwardResource ?? mapper.getMetadata(forward?.data.id)?.forwardResource ?? entry.platformId
  const bot = requireBot(ctx, route)
  const api = nativeApi(bot)
  let messages: unknown
  if (api.getForwardMsg) {
    try {
      const response = await api.getForwardMsg(resource)
      messages = Array.isArray(response) ? response : object(response).messages
    } catch (error) {
      if (!api._request) throw error
    }
  }
  // 兼容只接受 id 的 OneBot 实现。
  if ((!Array.isArray(messages) || !messages.length) && api._request) {
    const response = object(await api._request('get_forward_msg', { id: resource, message_id: resource }))
    if (response.retcode != null && response.retcode !== 0) throw new Error('Failed to retrieve forward message')
    const data = response.data ?? response
    messages = Array.isArray(data) ? data : object(data).messages
  }
  if (!Array.isArray(messages) || !messages.length) throw new Error('Forward content unavailable')

  const result = []
  for (const item of messages) {
    const record = object(item)
    const data = record.type === 'node' ? object(record.data) : record
    const sender = object(data.sender)
    const uid = String(sender.user_id ?? data.user_id ?? data.uin ?? '')
    const user_id = uid === bot.selfId ? loginId : await encodeStringId(uid, ctx, route)
    const nickname = String(sender.nickname ?? data.nickname ?? data.name ?? '')
    const content = []
    for (const part of segments(data.content ?? data.message)) {
      if (part.type === 'forward' && part.data.id != null) {
        content.push(forwardSegment(mapper, route, String(part.data.id)))
      } else if (part.type === 'at' && part.data.qq && part.data.qq !== 'all') {
        const target = String(part.data.qq)
        const qq = target === bot.selfId ? loginId : await encodeStringId(target, ctx, route)
        content.push({ type: 'at', data: { ...part.data, qq: String(qq) } })
      } else {
        content.push(part)
      }
    }
    result.push({ sender: { user_id, nickname }, time: toUnixSeconds(String(data.time ?? data.timestamp ?? meta.timestamp ?? '')), content })
  }
  return { messages: result }
}
