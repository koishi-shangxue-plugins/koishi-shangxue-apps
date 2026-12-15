import { logInfo, loggerError } from '../index'
import { QQTextImageLayout } from '../types'
import type { MessageIdMetadata } from './message-id-mapper'
import { defaultPassiveReplyCache, isQQOfficialPlatform, PassiveReplyCache, PassiveReplyEntry } from './passive-reply-cache'
import {
  buildQQMarkdownTextImageElements,
  normalizeQQMediaTextElements,
  shouldUseQQMarkdownLayout,
  supportsQQMarkdownImageAdapter,
} from './media'

export interface SendWithSessionOptions {
  onQQReference?: (selfId: string, channelId: string, referenceId: string) => void
  autoPassiveReply?: boolean
  passiveReplyCache?: PassiveReplyCache
  explicitReply?: { platformId: string; meta?: MessageIdMetadata }
  qqTextImageLayout?: QQTextImageLayout
}

function matchesConversation(
  entry: MessageIdMetadata,
  channelId: string,
  userId: string | null,
  isPrivate: boolean,
) {
  if (entry.isDirect !== undefined && entry.isDirect !== isPrivate) return false
  if (isPrivate) {
    if (entry.userId) return entry.userId === userId
    return !entry.channelId || entry.channelId === channelId || entry.channelId === userId
  }
  // OneBot may address a QQ guild by guild ID while the session names its subchannel.
  if (!entry.guildId && !entry.channelId) return true
  return entry.guildId === channelId || entry.channelId === channelId
}

async function resolveTargetBot(
  ctx: any,
  targetChannelId: string,
  targetUserId: string | null,
  selfId?: string,
  matchedEntry?: PassiveReplyEntry,
): Promise<any | null> {
  const bots: any[] = Array.isArray(ctx?.bots)
    ? ctx.bots
    : Object.values(ctx?.bots || {})

  if (matchedEntry?.session?.bot) {
    return matchedEntry.session.bot
  }

  if (matchedEntry?.selfId) {
    const byEntry = bots.find(b =>
      b.selfId === matchedEntry.selfId &&
      (!matchedEntry.platform || b.platform === matchedEntry.platform),
    ) || bots.find(b => b.selfId === matchedEntry.selfId)
    if (byEntry) return byEntry
  }

  if (selfId) {
    const bySelf = bots.find(b => b.selfId === selfId)
    if (bySelf) return bySelf
  }

  if (ctx?.database && typeof ctx.database.get === 'function') {
    try {
      if (targetChannelId) {
        let channels = await ctx.database.get('channel', { id: targetChannelId })
        if (channels.length === 0) {
          channels = await ctx.database.get('channel', { guildId: targetChannelId })
        }
        if (channels.length > 0 && channels[0].assignee) {
          const byAssignee = bots.find(b => b.selfId === channels[0].assignee)
          if (byAssignee) {
            logInfo(`Found bot by channel assignee: ${byAssignee.selfId}(${byAssignee.platform})`)
            return byAssignee
          }
        }

        const channelprivates = await ctx.database.get('channelprivate', { channelId: targetChannelId })
        if (channelprivates.length > 0 && channelprivates[0].botSelfId) {
          const byPrivate = bots.find(b => b.selfId === channelprivates[0].botSelfId)
          if (byPrivate) {
            logInfo(`Found bot by channelprivate: ${byPrivate.selfId}(${byPrivate.platform})`)
            return byPrivate
          }
        }
      }

      if (targetUserId) {
        const byUserPrivate = await ctx.database.get('channelprivate', { userId: targetUserId })
        if (byUserPrivate.length > 0 && byUserPrivate[0].botSelfId) {
          const bot = bots.find(b => b.selfId === byUserPrivate[0].botSelfId)
          if (bot) return bot
        }

        const bindings = await ctx.database.get('binding', { pid: targetUserId })
        if (bindings.length > 0 && bindings[0].botselfid) {
          const bot = bots.find(b => b.selfId === bindings[0].botselfid)
          if (bot) return bot
        }
      }
    } catch (error) {
      loggerError(`Error querying database for target bot: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const nonOneBot = bots.find(b => b && b.platform !== 'onebot')
  return nonOneBot || bots[0] || null
}

export async function sendWithSession(
  ctx: any,
  targetChannelId: string,
  targetUserId: string | null,
  elements: any[],
  isPrivate: boolean = false,
  selfId?: string,
  options: SendWithSessionOptions = {},
): Promise<string | string[]> {
  logInfo('=== sendWithSession called ===')
  logInfo(`targetChannelId: ${targetChannelId}, targetUserId: ${targetUserId}, isPrivate: ${isPrivate}, selfId: ${selfId}`)

  const cache = options.passiveReplyCache ?? defaultPassiveReplyCache
  const autoPassiveReply = options.autoPassiveReply !== false
  const { explicitReply } = options
  const now = Date.now()

  const explicitReplyEntry = explicitReply ? cache.getByMessageId(explicitReply.platformId, now) : undefined
  // Never let a quote select a bot or override the requested destination across chats.
  for (const source of [explicitReply?.meta, explicitReplyEntry]) {
    if (source && !matchesConversation(source, targetChannelId, targetUserId, isPrivate)) {
      throw new Error('The quoted message belongs to a different conversation')
    }
  }
  const latest = cache.getLatest(targetChannelId, targetUserId, isPrivate, now)
  const latestEntry = latest && matchesConversation(latest, targetChannelId, targetUserId, isPrivate)
    ? latest : undefined
  const targetBot = await resolveTargetBot(
    ctx,
    targetChannelId,
    targetUserId,
    selfId,
    explicitReplyEntry || latestEntry,
  )

  if (!targetBot) {
    throw new Error(`No suitable bot found for sending message${selfId ? ` (requested selfId: ${selfId})` : ''}`)
  }

  const isQQ = isQQOfficialPlatform(targetBot.platform)

  if (isQQ) {
    let passiveEntry: PassiveReplyEntry | undefined
    if (explicitReply) {
      if (explicitReplyEntry) {
        passiveEntry = explicitReplyEntry
        logInfo(
          '[onebot:passive-reply] Explicit reply matched cached session (platform=%s, msgId=%s, age=%dms, seqBefore=%d)',
          targetBot.platform,
          explicitReplyEntry.messageId,
          now - explicitReplyEntry.receivedAt,
          explicitReplyEntry.session?.seq || 0,
        )
      } else {
        logInfo(
          '[onebot:passive-reply] Explicit reply provided (msgId=%s), not auto-injecting unrelated latest session',
          explicitReply.platformId,
        )
      }
    } else if (!autoPassiveReply) {
      logInfo(
        '[onebot:passive-reply] Auto passive reply disabled (platform=%s, target=%s)',
        targetBot.platform,
        isPrivate ? (targetUserId || targetChannelId) : targetChannelId,
      )
    } else if (latestEntry) {
      passiveEntry = latestEntry
      logInfo(
        '[onebot:passive-reply] HIT (platform=%s, type=%s, target=%s, msgId=%s, age=%dms, seqBefore=%d)',
        targetBot.platform,
        isPrivate ? 'private' : 'group',
        isPrivate ? (targetUserId || targetChannelId) : targetChannelId,
        latestEntry.messageId,
        now - latestEntry.receivedAt,
        latestEntry.session?.seq || 0,
      )
    } else {
      logInfo(
        '[onebot:passive-reply] MISS/EXPIRED (platform=%s, type=%s, target=%s), sending without passive session',
        targetBot.platform,
        isPrivate ? 'private' : 'group',
        isPrivate ? (targetUserId || targetChannelId) : targetChannelId,
      )
    }

    const passiveSession = passiveEntry?.session
    const sendOptions = passiveSession ? { session: passiveSession } : undefined
    const referrer = passiveSession?.event?.referrer ?? passiveSession?.guildId
    const layoutMode: QQTextImageLayout = options.qqTextImageLayout ?? 'markdown'

    const dispatchQQ = async (payload: any[]): Promise<string | string[]> => {
      if (isPrivate) {
        const realUserId = targetUserId || (targetChannelId.startsWith('private:') ? targetChannelId.slice(8) : targetChannelId)
        if (targetBot.platform === 'qqguild' && passiveSession?.channelId) {
          return await targetBot.sendMessage(passiveSession.channelId, payload, referrer, sendOptions)
        } else if (typeof targetBot.sendPrivateMessage === 'function' && realUserId) {
          return await targetBot.sendPrivateMessage(realUserId, payload, passiveSession?.guildId, sendOptions)
        } else {
          return await targetBot.sendMessage(passiveSession?.channelId || realUserId, payload, referrer, sendOptions)
        }
      }
      const sendChannelId = passiveSession?.channelId || targetChannelId
      return await targetBot.sendMessage(sendChannelId, payload, referrer, sendOptions)
    }

    const hasSentResult = (res: any): boolean => {
      if (Array.isArray(res)) return res.length > 0
      return Boolean(res)
    }

    let outboundElements = elements
    let usedMarkdownLayout = false

    if (targetBot.platform === 'qq') {
      if (layoutMode === 'markdown' && shouldUseQQMarkdownLayout(elements)) {
        if (supportsQQMarkdownImageAdapter(targetBot)) {
          const markdownElements = await buildQQMarkdownTextImageElements(elements, ctx)
          if (markdownElements) {
            outboundElements = markdownElements
            usedMarkdownLayout = true
            logInfo(
              '[onebot:qq-markdown] Using native Markdown layout to preserve plugin text/image order (platform=%s)',
              targetBot.platform,
            )
          } else {
            logInfo('[onebot:qq-markdown] Could not convert image to data URI, falling back to msg_type:7 media layout')
            outboundElements = normalizeQQMediaTextElements(elements)
          }
        } else {
          logInfo('[onebot:qq-markdown] Target QQ adapter does not support <markdown> image upload, using msg_type:7 media layout')
          outboundElements = normalizeQQMediaTextElements(elements)
        }
      } else if (layoutMode === 'media') {
        outboundElements = normalizeQQMediaTextElements(elements)
      }
    }

    const formatError = (err: unknown): string => {
      if (err && typeof err === 'object') {
        const msg = (err as any).message
        const nested = (err as any).errors
        if (typeof msg === 'string' && msg.trim()) return msg
        if (Array.isArray(nested) && nested.length > 0) {
          return nested.map((e: any) => (e instanceof Error ? e.message : String(e))).join('; ')
        }
      }
      return String(err)
    }

    try {
      let result: string | string[]
      if (usedMarkdownLayout) {
        let markdownFailedReason: string | null = null
        try {
          result = await dispatchQQ(outboundElements)
          if (!hasSentResult(result)) {
            markdownFailedReason = 'empty send result'
          }
        } catch (mdError) {
          markdownFailedReason = formatError(mdError)
          result = []
        }

        if (markdownFailedReason !== null) {
          usedMarkdownLayout = false
          logInfo(
            '[onebot:qq-markdown] Markdown send failed (%s), falling back to msg_type:7 media layout',
            markdownFailedReason,
          )
          const fallbackElements = normalizeQQMediaTextElements(elements)
          result = await dispatchQQ(fallbackElements)
        }
      } else {
        result = await dispatchQQ(outboundElements)
      }

      logInfo(
        '[onebot:passive-reply] Sent on %s (passive=%s, markdown=%s, seqAfter=%s, result=%o)',
        targetBot.platform,
        Boolean(passiveSession),
        usedMarkdownLayout,
        passiveSession?.seq ?? 'n/a',
        result,
      )
      const firstId = Array.isArray(result) ? result[0] : result
      if (firstId && !isPrivate && targetBot.platform === 'qq' && options.onQQReference) {
        const channelId = passiveSession?.channelId || targetChannelId
        // Optional adapter extension. A failed lookup must never retry an already sent message.
        try {
          const ref = targetBot.messageReferences?.get?.(channelId, firstId)
          if (typeof ref === 'string') options.onQQReference(targetBot.selfId, channelId, ref)
        } catch (error) {
          logInfo('[onebot:msg-id] Could not read QQ reference: %s', formatError(error))
        }
      }
      return result
    } catch (error) {
      const errMsg = formatError(error)
      loggerError('QQ official platform send failed (platform=%s, passive=%s): %s', targetBot.platform, Boolean(passiveSession), errMsg)
      if (error instanceof Error && error.stack) {
        logInfo('[onebot:qq-send-error-stack] %s', error.stack)
      }
      throw new Error(
        `QQ platform ${isPrivate ? 'private' : 'group'} messaging failed${passiveSession ? '' : ' (may require msg_id from recent session)'}: ${errMsg}`,
      )
    }
  }

  // Non-QQ platforms: retain existing session.send -> sendActiveMessage fallback behavior
  if (!explicitReply && autoPassiveReply && latestEntry?.session && typeof latestEntry.session.send === 'function') {
    try {
      const result = await latestEntry.session.send(elements)
      if (result && (Array.isArray(result) ? result.length > 0 : true)) {
        logInfo('Successfully sent message using session.send (passive message)')
        return result
      }
    } catch (error) {
      loggerError('Session.send failed, falling back to active message sending:', error instanceof Error ? error.message : String(error))
    }
  }

  return await sendActiveMessage(ctx, targetChannelId, targetUserId, elements, isPrivate, targetBot.selfId, targetBot)
}

async function sendActiveMessage(
  ctx: any,
  targetChannelId: string,
  targetUserId: string | null,
  elements: any[],
  isPrivate: boolean,
  selfId?: string,
  resolvedBot?: any,
): Promise<string | string[]> {
  logInfo('=== sendActiveMessage called ===')
  const targetBot = resolvedBot || await resolveTargetBot(ctx, targetChannelId, targetUserId, selfId)

  if (!targetBot) {
    throw new Error(`No suitable bot found for sending message${selfId ? ` (requested selfId: ${selfId})` : ''}`)
  }

  logInfo(`Using bot: ${targetBot.selfId} (platform: ${targetBot.platform}) for ${isPrivate ? 'private' : 'group'} message`)

  if (isPrivate && targetUserId) {
    return await sendPrivateMessageWithPlatformAdaptation(targetBot, targetUserId, elements)
  } else {
    return await sendGroupMessageWithPlatformAdaptation(targetBot, targetChannelId, elements)
  }
}

async function sendPrivateMessageWithPlatformAdaptation(
  bot: any,
  userId: string,
  elements: any[],
): Promise<string | string[]> {
  if (typeof bot.sendPrivateMessage === 'function') {
    try {
      const result = await bot.sendPrivateMessage(userId, elements)
      if (result && (Array.isArray(result) ? result.length > 0 : true)) {
        return result
      }
    } catch (error) {
      if (isQQOfficialPlatform(bot.platform)) {
        const msg = error instanceof Error ? error.message : String(error)
        loggerError('QQ platform sendPrivateMessage failed:', msg)
        throw new Error(`QQ platform private messaging failed (may require msg_id from recent session): ${msg}`)
      }
    }
  }

  const channelFormats = [
    `private:${userId}`,
    userId,
  ]

  for (const channelId of channelFormats) {
    try {
      const result = await bot.sendMessage(channelId, elements)
      if (result && (Array.isArray(result) ? result.length > 0 : true)) {
        return result
      }
    } catch {
      continue
    }
  }

  throw new Error('Failed to send private message with all methods')
}

async function sendGroupMessageWithPlatformAdaptation(
  bot: any,
  channelId: string,
  elements: any[],
): Promise<string | string[]> {
  if (isQQOfficialPlatform(bot.platform)) {
    try {
      if (bot.sendMessage) {
        return await bot.sendMessage(channelId, elements)
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      loggerError('QQ platform group message failed:', msg)
      throw new Error(`QQ platform active messaging failed (may require msg_id from recent session): ${msg}`)
    }
  }

  const channelFormats = [
    channelId,
    `public:${channelId}`,
    `group:${channelId}`,
    `channel:${channelId}`,
  ]

  for (const format of channelFormats) {
    try {
      const result = await bot.sendMessage(format, elements)
      if (result && (Array.isArray(result) ? result.length > 0 : true)) {
        return result
      }
    } catch {
      continue
    }
  }

  throw new Error('Failed to send group message with all channel formats')
}
