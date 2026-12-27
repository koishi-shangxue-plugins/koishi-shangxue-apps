import type { Context } from 'koishi'
import { expandNodes, readForward } from '../forward'
import { requireNative } from '../native'
import { requireBot } from '../../bot-finder'
import { logInfo } from '../../index'
import type { ActionHandler, OneBotHandlerConfig, OneBotMessage } from '../../types'
import { encodeChannelId, encodeStringId, normalizeSelfId, resolveIdentity, Route } from '../../overflow/ids'
import { defaultMessageIdMapper, MessageIdMetadata } from '../../overflow/message-id-mapper'
import {
  elementsToOneBotMessage, oneBotMessageToElements, oneBotSegmentsToRawMessage, parseCQCode, toUnixSeconds,
} from '../../overflow/messages'
import { sendToRoute } from '../../overflow/send'

interface SendParams {
  message_type?: 'group' | 'private'
  group_id?: number | string
  user_id?: number | string
  message: string | OneBotMessage[]
  auto_escape?: boolean
}

export function createMessageHandlers(ctx: Context, config?: OneBotHandlerConfig): Record<string, ActionHandler> {
  const mapper = config?.messageIdMapper ?? defaultMessageIdMapper
  const loginId = normalizeSelfId(config?.selfId)

  async function send(params: SendParams) {
    const direct = params.message_type ? params.message_type === 'private' : params.group_id == null
    const target = direct
      ? await resolveIdentity(ctx, 'user', params.user_id)
      : await resolveIdentity(ctx, 'channel', params.group_id)
    const route: Route = {
      platform: target.platform, selfId: target.selfId,
      channelId: target.channelId, guildId: target.guildId,
      isDirect: direct, userId: direct ? target.rawId : undefined,
    }
    const bot = requireBot(ctx, route)
    const input = params.message
    const parse = config?.overflowMode === true && !params.auto_escape
    let segments: OneBotMessage[]
    if (typeof input === 'string') {
      segments = parse && input.includes('[CQ:') ? parseCQCode(input) : [{ type: 'text', data: { text: input } }]
    } else {
      segments = input
    }
    if (segments?.some(item => item?.type === 'node')) {
      segments = await expandNodes(ctx, mapper, route, loginId, segments)
    }
    const elements = await oneBotMessageToElements(segments, ctx, {
      route, loginId, messageIdMapper: mapper, autoEscape: !parse,
    })
    if (!elements.length) throw new Error('Empty message')
    if (direct && !route.channelId && bot.createDirectChannel) {
      const channel = await bot.createDirectChannel(route.userId, route.guildId || undefined)
      if (!channel?.id) throw new Error('Adapter returned no direct channel')
      route.channelId = channel.id
      await encodeStringId(route.userId, ctx, route)
    }
    const result = await sendToRoute(ctx, route, elements, config)
    const platformId = Array.isArray(result) ? result[0] : result
    if (!platformId) throw new Error('Adapter returned no message ID')
    const meta: MessageIdMetadata = {
      ...route,
      timestamp: Math.floor(Date.now() / 1000),
      messageType: direct ? 'private' : 'group',
      rawMessage: oneBotSegmentsToRawMessage(segments),
      message: segments,
      sender: {
        user_id: loginId, nickname: config?.selfname || 'Bot of Koishi', card: '',
        sex: 'unknown', age: 0, area: '', level: '0', role: 'member', title: '',
      },
    }
    const message_id = mapper.toNumeric(platformId, meta)
    // Some adapters expose a second identifier for delayed quotes.
    try {
      const references = (bot as { messageReferences?: { get(channel: string, id: string): string } }).messageReferences
      const alias = references?.get(route.channelId, platformId)
      if (typeof alias === 'string') mapper.rememberReference(message_id, alias)
    } catch (error) {
      logInfo('Could not read message reference: %s', error)
    }
    return { message_id }
  }

  function sendForward(params: SendParams & { messages?: OneBotMessage[] }, message_type: 'group' | 'private') {
    const message = params.messages ?? params.message
    if (!Array.isArray(message) || !message.length || message.some(item => item?.type !== 'node' || !item.data)) {
      throw new Error('Expected forward nodes')
    }
    return send({ ...params, message, message_type })
  }

  function lookup(id: string | number) {
    const entry = mapper.getEntry(id)
    const meta = entry?.meta
    if (!meta?.platform || !meta.selfId || meta.requestType || meta.forwardResource) throw new Error('Unknown or expired message ID')
    const route = { ...meta, platform: meta.platform, selfId: meta.selfId }
    return { entry, meta, route, bot: requireBot(ctx, route) }
  }

  return {
    send_msg: send,
    send_group_msg: params => send({ ...params, message_type: 'group' }),
    send_private_msg: params => send({ ...params, message_type: 'private' }),
    send_group_forward_msg: params => sendForward(params, 'group'),
    send_private_forward_msg: params => sendForward(params, 'private'),

    delete_msg: async ({ message_id }) => {
      const { entry, route, bot } = lookup(message_id)
      if (!route.channelId) throw new Error('Unknown message channel')
      await bot.deleteMessage(route.channelId, entry.platformId)
      return {}
    },

    get_msg: async ({ message_id }) => {
      const { entry, meta, route, bot } = lookup(message_id)
      let message: Awaited<ReturnType<typeof bot.getMessage>>
      if (route.channelId && bot.getMessage) {
        try {
          message = await bot.getMessage(route.channelId, entry.platformId)
        } catch (error) {
          logInfo('Using cached message: %s', error)
        }
      }
      const senderId = message?.user?.id || meta.userId
      const userId = meta.sender?.user_id ?? (senderId && (senderId === bot.selfId || senderId === bot.user?.id)
        ? loginId : await encodeStringId(senderId, ctx, { platform: bot.platform, selfId: bot.selfId }))
      let segments = meta.message || []
      if (message?.elements?.length) {
        segments = await elementsToOneBotMessage(message.elements, ctx, route.platform, {
          selfId: bot.selfId, botUserId: bot.user?.id, messageIdMapper: mapper, route, loginId,
        })
      } else if (message?.content) {
        segments = [{ type: 'text', data: { text: message.content } }]
      }
      return {
        message_id: entry.numericId,
        real_id: entry.numericId,
        sender: {
          sex: 'unknown', age: 0, area: '', level: '0', role: 'member', title: '',
          ...meta.sender, user_id: userId,
          nickname: message?.user?.name || message?.user?.nick || meta.sender?.nickname || '',
          card: message?.user?.nick || meta.sender?.card || '',
        },
        time: toUnixSeconds(message?.timestamp ?? meta.timestamp),
        message: segments,
        raw_message: oneBotSegmentsToRawMessage(segments) || meta.rawMessage || '',
        message_type: route.isDirect ? 'private' : 'group',
        ...(!route.isDirect && { group_id: await encodeChannelId(route.channelId, ctx, route) }),
      }
    },
    mark_msg_as_read: async ({ message_id }) => {
      const { entry, bot } = lookup(message_id)
      await requireNative(bot, 'markMsgAsRead')(entry.platformId)
      return {}
    },
    get_forward_msg: params => readForward(ctx, mapper, loginId, params.id ?? params.message_id),
  }
}
