import {
  oneBotMessageToElements,
  elementsToOneBotMessage,
  decodeStringId,
  decodeChannelId,
  encodeStringId,
  encodeChannelId,
  normalizeSelfId,
  extractExplicitReplyId,
  oneBotSegmentsToRawMessage,
  sendWithSession,
  toUnixSeconds,
} from '../../utils'
import { defaultMessageIdMapper } from '../../message-id-mapper'
import { defaultPassiveReplyCache } from '../../passive-reply-cache'
import { logInfo, loggerError } from '../../index'
import { ActionHandler, ClientState, OneBotHandlerConfig } from '../../types'
import { BotFinder } from '../../bot-finder'
import { Context } from 'koishi'

async function sendMessage(
  ctx: Context,
  params: {
    message: string | any[]
    user_id?: string | number
    group_id?: string | number
    message_type?: 'private' | 'group'
    auto_escape?: boolean
  },
  clientState: ClientState,
  config?: OneBotHandlerConfig,
): Promise<{ message_id: number }> {
  const mapper = config?.messageIdMapper ?? defaultMessageIdMapper
  const passiveReplyCache = config?.passiveReplyCache ?? defaultPassiveReplyCache
  const autoPassiveReply = config?.autoPassiveReply !== false

  logInfo('=== sendMessage called ===')
  logInfo(`clientState.selfId: ${clientState.selfId}, lastMessageId: ${clientState.lastMessageId}`)
  logInfo(`params: ${JSON.stringify(params)}`)

  const autoEscape = Boolean(params.auto_escape)
  const explicitReplyMessageId = extractExplicitReplyId(params.message, mapper, autoEscape)
  const elements = await oneBotMessageToElements(params.message, ctx, {
    autoEscape,
    messageIdMapper: mapper,
  })

  let isPrivate = false
  let targetChannelId: string
  let targetUserId: string | null = null

  if (params.message_type === 'group') {
    isPrivate = false
    if (params.group_id !== undefined && params.group_id !== null && String(params.group_id) !== '') {
      targetChannelId = await decodeChannelId(params.group_id, ctx)
    } else {
      throw new Error('group_id is required for group message')
    }
    targetUserId = null
  } else if (params.message_type === 'private') {
    isPrivate = true
    if (params.user_id !== undefined && params.user_id !== null && String(params.user_id) !== '') {
      targetUserId = await decodeStringId(params.user_id, ctx)
      targetChannelId = `private:${targetUserId}`
    } else {
      throw new Error('user_id is required for private message')
    }
  } else if (params.group_id !== undefined && params.group_id !== null && String(params.group_id) !== '') {
    isPrivate = false
    targetChannelId = await decodeChannelId(params.group_id, ctx)
    targetUserId = null
  } else if (params.user_id !== undefined && params.user_id !== null && String(params.user_id) !== '') {
    isPrivate = true
    targetUserId = await decodeStringId(params.user_id, ctx)
    targetChannelId = `private:${targetUserId}`
  } else {
    throw new Error('Invalid parameters: must specify message_type or provide user_id/group_id')
  }

  let qqReference: [string, string, string] | undefined
  const result = await sendWithSession(
    ctx,
    targetChannelId,
    targetUserId,
    elements,
    isPrivate,
    clientState.selfId,
    {
      autoPassiveReply,
      onQQReference: (...args) => { qqReference = args },
      passiveReplyCache,
      hasExplicitReply: Boolean(explicitReplyMessageId),
      explicitReplyMessageId,
      qqTextImageLayout: config?.qqTextImageLayout ?? 'markdown',
    },
  )

  const rawPlatformMessageId = Array.isArray(result) ? result[0] : result
  const cachedEntry = passiveReplyCache.getLatest(targetChannelId, targetUserId, isPrivate)
  const rawMessageText = typeof params.message === 'string'
    ? params.message
    : Array.isArray(params.message)
      ? oneBotSegmentsToRawMessage(params.message)
      : ''

  const numericMessageId = mapper.toNumeric(rawPlatformMessageId, {
    channelId: isPrivate ? (targetUserId || targetChannelId) : targetChannelId,
    guildId: isPrivate ? undefined : targetChannelId,
    userId: targetUserId || undefined,
    isDirect: isPrivate,
    platform: cachedEntry?.platform,
    selfId: cachedEntry?.selfId || clientState.selfId,
    // Overflow expects the OneBot login ID, which can differ from the adapter's account.
    sender: {
      user_id: normalizeSelfId(config?.selfId || clientState.selfId || cachedEntry?.selfId),
      nickname: config?.selfname || 'Bot of Koishi',
      card: '',
      sex: 'unknown',
      age: 0,
      area: '',
      level: '0',
      role: 'member',
      title: '',
    },
    timestamp: Math.floor(Date.now() / 1000),
    messageType: isPrivate ? 'private' : 'group',
    rawMessage: rawMessageText,
    message: Array.isArray(params.message)
      ? params.message
      : [{ type: 'text', data: { text: rawMessageText } }],
  })

  if (qqReference) mapper.rememberQQReference(numericMessageId, ...qqReference)

  logInfo(
    '[onebot:msg-id] Outbound sendMessage result rawId=%s -> int32 message_id=%d',
    rawPlatformMessageId ?? 'ephemeral',
    numericMessageId,
  )

  return {
    message_id: numericMessageId,
  }
}

export function createMessageHandlers(
  ctx: Context,
  config?: OneBotHandlerConfig,
  botFinder?: BotFinder,
): Record<string, ActionHandler> {
  const finder = botFinder || new BotFinder(ctx)
  const mapper = config?.messageIdMapper ?? defaultMessageIdMapper

  const resolveBotForMessage = async (
    meta: { selfId?: string; platform?: string; channelId?: string } | undefined,
    params: any,
    clientState: ClientState,
  ) => {
    const bots: any[] = Array.isArray(ctx.bots) ? ctx.bots : Object.values(ctx.bots || {})
    if (meta?.selfId) {
      const matched = bots.find(b =>
        b.selfId === meta.selfId && (!meta.platform || b.platform === meta.platform),
      ) || bots.find(b => b.selfId === meta.selfId)
      if (matched) return matched
    }
    try {
      return await finder.findBot(params, clientState)
    } catch {
      return bots[0] || null
    }
  }

  return {
    send_msg: async (params: {
      message_type?: 'private' | 'group'
      user_id?: string | number
      group_id?: string | number
      message: string | any[]
      auto_escape?: boolean
    }, clientState: ClientState) => {
      return await sendMessage(ctx, params, clientState, config)
    },

    send_private_msg: async (params: {
      user_id: string | number
      message: string | any[]
      auto_escape?: boolean
    }, clientState: ClientState) => {
      return await sendMessage(ctx, { ...params, message_type: 'private' }, clientState, config)
    },

    send_group_msg: async (params: {
      group_id: string | number
      message: string | any[]
      auto_escape?: boolean
    }, clientState: ClientState) => {
      return await sendMessage(ctx, { ...params, message_type: 'group' }, clientState, config)
    },

    delete_msg: async (params: {
      message_id: string | number
    }, clientState: ClientState) => {
      const entry = mapper.getEntry(params.message_id)
      const platformMessageId = mapper.resolvePlatformId(params.message_id)
      const channelId = entry?.meta?.channelId || ''

      logInfo(
        '[onebot:msg-id] delete_msg input=%s -> platformId=%s, channelId=%s',
        params.message_id,
        platformMessageId,
        channelId || '(empty)',
      )

      const bot = await resolveBotForMessage(entry?.meta, params, clientState)
      if (!bot) {
        logInfo('delete_msg: no bot available, ignoring')
        return {}
      }

      if (typeof bot.deleteMessage !== 'function') {
        logInfo('Bot %s (platform: %s) does not support deleteMessage', bot.selfId, bot.platform)
        return {}
      }

      try {
        await bot.deleteMessage(channelId, platformMessageId)
      } catch (error) {
        loggerError(
          'Failed to delete message %s (platformId=%s, channelId=%s): %s',
          params.message_id,
          platformMessageId,
          channelId,
          error instanceof Error ? error.message : String(error),
        )
        if (error instanceof Error && error.stack) {
          logInfo('[onebot:delete-msg-stack] %s', error.stack)
        }
      }

      return {}
    },

    get_msg: async (params: {
      message_id: string | number
    }, clientState: ClientState) => {
      const entry = mapper.getEntry(params.message_id)
      const platformMessageId = mapper.resolvePlatformId(params.message_id)
      const channelId = entry?.meta?.channelId || ''

      logInfo(
        '[onebot:msg-id] get_msg input=%s -> platformId=%s, channelId=%s',
        params.message_id,
        platformMessageId,
        channelId || '(empty)',
      )

      const bot = await resolveBotForMessage(entry?.meta, params, clientState)

      if (bot && typeof bot.getMessage === 'function') {
        try {
          const message = await bot.getMessage(channelId, platformMessageId)
          if (message) {
            const mappedMsgId = mapper.toNumeric(message.id || platformMessageId, entry?.meta)
            const encodedUserId = entry?.meta?.sender?.user_id
              ?? await encodeStringId(message.user?.id || entry?.meta?.userId || '', ctx)
            const isPrivate = message.channel?.type === 1 || Boolean(entry?.meta?.isDirect)
            const segments = Array.isArray(message.elements) && message.elements.length > 0
              ? await elementsToOneBotMessage(message.elements, ctx, bot.platform, {
                  selfId: bot.selfId,
                  botUserId: bot.user?.id,
                  messageIdMapper: mapper,
                })
              : (message.content
                  ? [{ type: 'text', data: { text: String(message.content) } }]
                  : (entry?.meta?.message || []))

            const rawMessage = oneBotSegmentsToRawMessage(segments) || String(message.content || entry?.meta?.rawMessage || '')
            const nickname = String(message.user?.name || message.user?.nick || entry?.meta?.sender?.nickname || '')
            const card = String(message.user?.nick || entry?.meta?.sender?.card || '')

            const result: Record<string, any> = {
              message_id: mappedMsgId,
              real_id: mappedMsgId,
              sender: {
                user_id: encodedUserId,
                nickname,
                card,
                sex: 'unknown',
                age: 0,
                area: '',
                level: '0',
                role: entry?.meta?.sender?.role || 'member',
                title: '',
              },
              time: toUnixSeconds(message.timestamp ?? entry?.meta?.timestamp),
              message: segments,
              raw_message: rawMessage,
              message_type: isPrivate ? 'private' : 'group',
            }

            if (!isPrivate) {
              const groupSource = message.guild?.id || message.channel?.id || entry?.meta?.guildId || entry?.meta?.channelId
              if (groupSource) {
                result.group_id = await encodeChannelId(String(groupSource), ctx)
              }
            }

            return result
          }
        } catch (error) {
          logInfo(
            'bot.getMessage failed for %s (platformId=%s): %s, falling back to cache',
            params.message_id,
            platformMessageId,
            error instanceof Error ? error.message : String(error),
          )
        }
      }

      // Graceful fallback using cached metadata from MessageIdMapper (essential for QQ official bot)
      if (entry?.meta) {
        const meta = entry.meta
        const encodedUserId = meta.sender?.user_id
          ?? (meta.userId ? await encodeStringId(meta.userId, ctx) : 0)
        const isPrivate = meta.messageType === 'private' || Boolean(meta.isDirect)
        const fallbackResult: Record<string, any> = {
          message_id: entry.numericId,
          real_id: entry.numericId,
          sender: meta.sender ? {
            user_id: encodedUserId,
            nickname: String(meta.sender.nickname || ''),
            card: String(meta.sender.card || ''),
            sex: String(meta.sender.sex || 'unknown'),
            age: Number(meta.sender.age) || 0,
            area: String(meta.sender.area || ''),
            level: String(meta.sender.level || '0'),
            role: meta.sender.role || 'member',
            title: String(meta.sender.title || ''),
          } : {
            user_id: encodedUserId,
            nickname: '',
            card: '',
            sex: 'unknown',
            age: 0,
            area: '',
            level: '0',
            role: 'member',
            title: '',
          },
          time: toUnixSeconds(meta.timestamp),
          message: meta.message || (meta.rawMessage ? [{ type: 'text', data: { text: meta.rawMessage } }] : []),
          raw_message: String(meta.rawMessage || ''),
          message_type: isPrivate ? 'private' : 'group',
        }

        if (!isPrivate && (meta.guildId || meta.channelId)) {
          fallbackResult.group_id = await encodeChannelId(String(meta.guildId || meta.channelId), ctx)
        }

        return fallbackResult
      }

      throw new Error('Message not found')
    },

    send_group_forward_msg: async (params: {
      group_id: string | number
      messages: any[]
    }, clientState: ClientState) => {
      return await sendMessage(ctx, {
        group_id: params.group_id,
        message: params.messages,
        message_type: 'group',
      }, clientState, config)
    },

    send_private_forward_msg: async (params: {
      user_id: string | number
      messages: any[]
    }, clientState: ClientState) => {
      return await sendMessage(ctx, {
        user_id: params.user_id,
        message: params.messages,
        message_type: 'private',
      }, clientState, config)
    },

    mark_msg_as_read: async (params: {
      message_id: string | number
    }, clientState: ClientState) => {
      return {}
    },

    get_forward_msg: async (params: {
      id: string
    }, clientState: ClientState) => {
      return {
        messages: [],
      }
    },
  }
}
