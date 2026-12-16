import { h, Session } from 'koishi'
import { logInfo } from '../index'
import { CQCode, OneBotMessage } from '../types'
import { generateId, cqCodeToOneBotMessage } from '../utils'
import { defaultMessageIdMapper, MessageIdMapper, MessageIdMetadata } from './message-id-mapper'
import { extractMemberRole, isQQOfficialPlatform } from './passive-reply-cache'
import { decodeStringId, encodeStringId, encodeChannelId, normalizeSelfId } from './ids'
import { normalizeMediaUrl } from './media'

export interface SessionEventOptions {
  messageIdMapper?: MessageIdMapper
}

export interface ElementsToOneBotOptions {
  resolveQuoteId?: (id: string) => string
  selfId?: string
  botUserId?: string
  messageIdMapper?: MessageIdMapper
}

export interface OneBotToElementsOptions {
  autoEscape?: boolean
  messageIdMapper?: MessageIdMapper
}

/**
 * Converts a timestamp (milliseconds, seconds, ISO string, or Date) into an integer Unix timestamp in seconds.
 */
export function toUnixSeconds(timestamp?: number | string | Date | null): number {
  let numeric: number
  if (timestamp instanceof Date) {
    numeric = timestamp.getTime()
  } else if (typeof timestamp === 'string') {
    const asNum = Number(timestamp)
    numeric = Number.isFinite(asNum) ? asNum : Date.parse(timestamp)
  } else if (typeof timestamp === 'number') {
    numeric = timestamp
  } else {
    numeric = Date.now()
  }

  if (!Number.isFinite(numeric) || numeric <= 0) {
    return Math.floor(Date.now() / 1000)
  }
  // Treat values < 1e11 as already in seconds (covers dates up to year 5138)
  return numeric < 1e11 ? Math.floor(numeric) : Math.floor(numeric / 1000)
}

function escapeCQText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/\[/g, '&#91;')
    .replace(/\]/g, '&#93;')
}

function escapeCQParam(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/\[/g, '&#91;')
    .replace(/\]/g, '&#93;')
    .replace(/,/g, '&#44;')
}

function unescapeCQ(text: string): string {
  return text
    .replace(/&#44;/g, ',')
    .replace(/&#91;/g, '[')
    .replace(/&#93;/g, ']')
    .replace(/&amp;/g, '&')
}

export function oneBotSegmentsToRawMessage(segments: OneBotMessage[]): string {
  const parts: string[] = []
  for (const segment of segments) {
    if (!segment || !segment.type) continue
    if (segment.type === 'text') {
      parts.push(String(segment.data?.text ?? ''))
      continue
    }
    const entries = Object.entries(segment.data || {})
      .filter(([, value]) => value !== undefined && value !== null && String(value) !== '')
      .map(([key, value]) => `${key}=${escapeCQParam(String(value))}`)
    parts.push(entries.length > 0 ? `[CQ:${segment.type},${entries.join(',')}]` : `[CQ:${segment.type}]`)
  }
  return parts.join('')
}

export async function sessionToOneBotEvent(
  session: Session,
  ctx: any,
  configSelfId?: string,
  options: SessionEventOptions = {},
): Promise<any | null> {
  const mapper = options.messageIdMapper ?? defaultMessageIdMapper
  const baseEvent = {
    time: toUnixSeconds(session.timestamp),
    self_id: normalizeSelfId(configSelfId || session.selfId),
  }

  switch (session.type) {
    case 'message':
    case 'message-created':
      return await createMessageEvent(session, baseEvent, ctx, configSelfId, mapper)

    case 'friend-request':
      return await createFriendRequestEvent(session, baseEvent, ctx)

    case 'guild-member-request':
      return await createGroupRequestEvent(session, baseEvent, ctx)

    case 'message-deleted':
      return await createMessageDeleteEvent(session, baseEvent, ctx, mapper)

    case 'guild-member-added':
    case 'guild-member-deleted':
    case 'guild-member-removed':
      return await createMemberChangeEvent(session, baseEvent, ctx)

    default:
      return null
  }
}

async function createMessageEvent(
  session: Session,
  baseEvent: { time: number; self_id: number },
  ctx: any,
  configSelfId: string | undefined,
  mapper: MessageIdMapper,
): Promise<any> {
  const isGroupMessage = !session.isDirect && Boolean(session.guildId || session.channelId)
  const userId = await encodeStringId(session.userId || '', ctx)
  const isQQ = isQQOfficialPlatform(session.platform)

  const resolveQuoteId = (id: string) => session.platform === 'qq'
    ? mapper.resolveQQReference(session.selfId, session.channelId || session.guildId, id)
    : id
  const messageSegments = await elementsToOneBotMessage(session.elements || [], ctx, session.platform, {
    resolveQuoteId,
    selfId: session.selfId,
    botUserId: (session as any).bot?.user?.id,
    messageIdMapper: mapper,
  })

  // Prepend reply segment when Koishi exposes quoted message on `session.quote`
  const quoteId = session.quote?.id || (session.quote as any)?.messageId
  if (quoteId && !messageSegments.some(seg => seg.type === 'reply')) {
    // A reply must not overwrite the original message's group or bot routing metadata.
    const platformId = resolveQuoteId(String(quoteId))
    const mappedQuoteId = mapper.toNumeric(platformId, mapper.hasPlatform(platformId) ? undefined : {
      channelId: session.channelId || session.guildId,
      guildId: session.guildId,
      isDirect: session.isDirect,
      platform: session.platform,
      selfId: session.selfId,
    })
    messageSegments.unshift({
      type: 'reply',
      data: { id: mappedQuoteId },
    })
  }

  let rawMessage: string
  if (isQQ) {
    const builtRaw = oneBotSegmentsToRawMessage(messageSegments)
    const strippedRaw = typeof (session as any).stripped?.content === 'string'
      ? (session as any).stripped.content.replace(/^[\s\u200b]+/, '')
      : ''
    rawMessage = builtRaw || strippedRaw
  } else {
    rawMessage = String(session.content ?? oneBotSegmentsToRawMessage(messageSegments) ?? '')
  }

  const nickname = String(
    session.author?.nick ||
    session.author?.name ||
    (session as any).username ||
    session.userId ||
    '',
  )
  const card = String(session.author?.nick || '')
  const role = getMemberRole(session)

  const sender = {
    user_id: userId,
    nickname,
    card,
    sex: 'unknown',
    age: 0,
    area: '',
    level: '0',
    role,
    title: '',
  }

  const meta: MessageIdMetadata = {
    channelId: session.channelId || session.guildId || (session.isDirect ? session.userId : ''),
    guildId: session.guildId,
    userId: session.userId,
    isDirect: Boolean(session.isDirect),
    platform: session.platform,
    selfId: session.selfId,
    timestamp: baseEvent.time,
    messageType: isGroupMessage ? 'group' : 'private',
    rawMessage,
    message: messageSegments,
    sender,
  }

  const messageId = mapper.toNumeric(session.messageId, meta)

  const event: any = {
    post_type: 'message',
    message_type: isGroupMessage ? 'group' : 'private',
    sub_type: isGroupMessage ? 'normal' : 'friend',
    message_id: messageId,
    user_id: userId,
    message: messageSegments,
    raw_message: rawMessage,
    font: 0,
    sender,
    time: baseEvent.time,
    self_id: normalizeSelfId(configSelfId || session.selfId),
  }

  if (isGroupMessage) {
    const groupId = session.guildId || session.channelId || ''
    event.group_id = await encodeChannelId(groupId, ctx)
  }

  return event
}

async function createFriendRequestEvent(session: Session, baseEvent: any, ctx: any): Promise<any> {
  const userId = await encodeStringId(session.userId || '', ctx)
  return {
    ...baseEvent,
    post_type: 'request',
    request_type: 'friend',
    sub_type: '',
    user_id: userId,
    comment: String(session.content || ''),
    flag: String(session.messageId || generateId()),
  }
}

async function createGroupRequestEvent(session: Session, baseEvent: any, ctx: any): Promise<any> {
  const userId = await encodeStringId(session.userId || '', ctx)
  const groupId = await encodeChannelId(session.guildId || session.channelId || '', ctx)
  return {
    ...baseEvent,
    post_type: 'request',
    request_type: 'group',
    sub_type: 'add',
    user_id: userId,
    group_id: groupId,
    comment: String(session.content || ''),
    flag: String(session.messageId || generateId()),
  }
}

async function createMessageDeleteEvent(
  session: Session,
  baseEvent: any,
  ctx: any,
  mapper: MessageIdMapper,
): Promise<any> {
  const userId = await encodeStringId(session.userId || '', ctx)
  const operatorId = await encodeStringId(session.operatorId || session.userId || '', ctx)
  const messageId = mapper.toNumeric(session.messageId, {
    channelId: session.channelId || session.guildId,
    guildId: session.guildId,
    userId: session.userId,
    isDirect: Boolean(session.isDirect),
    platform: session.platform,
    selfId: session.selfId,
  })
  const groupKey = session.guildId || session.channelId
  const groupPart = (!session.isDirect && groupKey)
    ? { group_id: await encodeChannelId(groupKey, ctx) }
    : {}

  return {
    ...baseEvent,
    post_type: 'notice',
    notice_type: session.isDirect ? 'friend_recall' : 'group_recall',
    sub_type: '',
    user_id: userId,
    operator_id: operatorId,
    message_id: messageId,
    ...groupPart,
  }
}

async function createMemberChangeEvent(session: Session, baseEvent: any, ctx: any): Promise<any> {
  const userId = await encodeStringId(session.userId || '', ctx)
  const operatorId = await encodeStringId(session.operatorId || session.userId || '', ctx)
  const groupId = await encodeChannelId(session.guildId || session.channelId || '', ctx)
  const isAdded = session.type === 'guild-member-added'

  return {
    ...baseEvent,
    post_type: 'notice',
    notice_type: isAdded ? 'group_increase' : 'group_decrease',
    sub_type: String(session.subtype || (isAdded ? 'approve' : 'leave')),
    user_id: userId,
    operator_id: operatorId,
    group_id: groupId,
  }
}

function getMemberRole(session: Session): 'owner' | 'admin' | 'member' {
  return extractMemberRole(session.author?.roles)
}

export async function elementsToOneBotMessage(
  elements: h[],
  ctx: any,
  platform?: string,
  options: ElementsToOneBotOptions = {},
): Promise<OneBotMessage[]> {
  const result: OneBotMessage[] = []
  const mapper = options.messageIdMapper ?? defaultMessageIdMapper
  const isQQ = isQQOfficialPlatform(platform)

  const selfIds = new Set<string>()
  if (options.selfId) selfIds.add(String(options.selfId))
  if (options.botUserId) selfIds.add(String(options.botUserId))

  let hasEmittedContent = false
  let trimLeadingSpaceOnNextText = isQQ

  for (const element of elements || []) {
    if (!element) continue

    if (isQQ && element.type === 'at' && element.attrs?.type !== 'all') {
      const targetId = element.attrs?.id !== undefined && element.attrs?.id !== null
        ? String(element.attrs.id)
        : ''
      const isBotMention = selfIds.size > 0
        ? selfIds.has(targetId)
        : !hasEmittedContent

      if (isBotMention) {
        if (!hasEmittedContent) {
          trimLeadingSpaceOnNextText = true
        }
        continue
      }
    }

    if (element.type === 'text') {
      let text = String(element.attrs?.content ?? element.children?.join('') ?? '')
      if (isQQ && trimLeadingSpaceOnNextText) {
        text = text.replace(/^[\s\u200b]+/, '')
        trimLeadingSpaceOnNextText = false
        if (!text) {
          continue
        }
      }
      result.push({
        type: 'text',
        data: { text },
      })
      if (text.length > 0) {
        hasEmittedContent = true
      }
      continue
    }

    const segment = await elementToSegment(element, ctx, mapper, options.resolveQuoteId)
    if (segment) {
      result.push(segment)
      hasEmittedContent = true
      trimLeadingSpaceOnNextText = false
    }
  }

  return result
}

async function elementToSegment(
  element: h,
  ctx: any,
  mapper: MessageIdMapper = defaultMessageIdMapper,
  resolveQuoteId?: (id: string) => string,
): Promise<OneBotMessage | null> {
  switch (element.type) {
    case 'text':
      return {
        type: 'text',
        data: { text: String(element.attrs?.content ?? element.children?.join('') ?? '') },
      }

    case 'at':
      if (element.attrs?.type === 'all') {
        return { type: 'at', data: { qq: 'all' } }
      } else {
        const rawId = element.attrs?.id !== undefined && element.attrs?.id !== null
          ? String(element.attrs.id)
          : ''
        const encodedId = rawId ? await encodeStringId(rawId, ctx) : 0
        return {
          type: 'at',
          data: {
            qq: encodedId > 0 ? String(encodedId) : rawId,
            name: String(element.attrs?.name || ''),
          },
        }
      }

    case 'img':
    case 'image': {
      const src = String(element.attrs?.src || element.attrs?.url || '')
      return {
        type: 'image',
        data: {
          file: src,
          url: src,
        },
      }
    }

    case 'audio': {
      const src = String(element.attrs?.src || element.attrs?.url || '')
      return {
        type: 'record',
        data: {
          file: src,
          url: src,
        },
      }
    }

    case 'video': {
      const src = String(element.attrs?.src || element.attrs?.url || '')
      return {
        type: 'video',
        data: {
          file: src,
          url: src,
        },
      }
    }

    case 'face':
      return {
        type: 'face',
        data: { id: String(element.attrs?.id ?? '0') },
      }

    case 'emoji': {
      const rawId = element.attrs?.id !== undefined && element.attrs?.id !== null
        ? String(element.attrs.id)
        : ''
      if (rawId && /^\d+$/.test(rawId)) {
        return {
          type: 'face',
          data: { id: rawId },
        }
      }
      return {
        type: 'text',
        data: { text: String(element.attrs?.name || '[emoji]') },
      }
    }

    case 'reply':
    case 'quote': {
      const rawId = element.attrs?.id
      if (rawId === undefined || rawId === null || String(rawId).trim() === '') {
        return null
      }
      const mappedId = mapper.toNumeric(resolveQuoteId?.(String(rawId)) ?? String(rawId))
      return {
        type: 'reply',
        data: { id: mappedId },
      }
    }

    default:
      return {
        type: 'text',
        data: { text: `[${element.type}]` },
      }
  }
}

/**
 * Inspects an outbound OneBot message payload (array or CQ-code string) to determine whether
 * it explicitly contains a `reply` segment. Keep the original entry's routing metadata.
 */
export function extractExplicitReply(
  message: string | OneBotMessage[],
  mapper: MessageIdMapper = defaultMessageIdMapper,
  autoEscape = false,
): { platformId: string; meta?: MessageIdMetadata } | undefined {
  let segments: OneBotMessage[]
  if (typeof message === 'string') {
    if (autoEscape || !message.includes('[CQ:')) return undefined
    segments = cqCodeToOneBotMessage(parseCQCode(message))
  } else if (Array.isArray(message)) {
    segments = message
  } else {
    return undefined
  }

  for (const seg of segments) {
    if (seg?.type === 'reply' && seg.data?.id !== undefined && seg.data?.id !== null) {
      const entry = mapper.getEntry(seg.data.id)
      if (entry) return entry
      if (String(seg.data.id)) return { platformId: String(seg.data.id) }
    }
  }
  return undefined
}

export async function oneBotMessageToElements(
  message: string | OneBotMessage[],
  ctx: any,
  options: OneBotToElementsOptions = {},
): Promise<h[]> {
  const mapper = options.messageIdMapper ?? defaultMessageIdMapper

  if (typeof message === 'string') {
    if (options.autoEscape || !message.includes('[CQ:')) {
      return [h.text(message)]
    }
    const parsedSegments = cqCodeToOneBotMessage(parseCQCode(message))
    return oneBotMessageToElements(parsedSegments, ctx, { ...options, autoEscape: true })
  }

  if (!Array.isArray(message)) {
    return []
  }

  const hasForwardNodes = message.some(seg => seg?.type === 'node')

  if (hasForwardNodes) {
    const messageElements: h[] = []

    for (const segment of message) {
      if (!segment) continue
      if (segment.type === 'node') {
        const nodeElements = await processForwardNode(segment, ctx, mapper)
        messageElements.push(...nodeElements)
      } else {
        const element = await segmentToElement(segment, ctx, mapper)
        if (element) {
          messageElements.push(element)
        }
      }
    }

    return [h('figure', messageElements)]
  }

  const elements: h[] = []
  for (const segment of message) {
    if (!segment) continue
    const element = await segmentToElement(segment, ctx, mapper)
    if (element) {
      elements.push(element)
    }
  }

  return elements
}

async function processForwardNode(
  segment: OneBotMessage,
  ctx: any,
  mapper: MessageIdMapper = defaultMessageIdMapper,
): Promise<h[]> {
  const nodeData = segment.data

  if (!nodeData) {
    return []
  }

  if (nodeData.content) {
    const contentElements = await oneBotMessageToElements(nodeData.content, ctx, {
      messageIdMapper: mapper,
    })

    const attrs: Record<string, any> = {}

    if (nodeData.uin || nodeData.user_id) {
      const userId = nodeData.uin || nodeData.user_id
      const decodedUserId = await decodeStringId(userId, ctx)
      attrs.userId = decodedUserId || String(userId)
    }

    if (nodeData.name || nodeData.nickname) {
      attrs.nickname = String(nodeData.name || nodeData.nickname)
    }

    return [h('message', attrs, contentElements)]
  } else if (nodeData.id !== undefined && nodeData.id !== null) {
    const restoredId = mapper.resolvePlatformId(nodeData.id)
    logInfo('Forward node with message id is not fully supported: %s (restored=%s)', nodeData.id, restoredId)
    return [h.text(`[ ID: ${restoredId}]`)]
  }

  return []
}

async function segmentToElement(
  segment: OneBotMessage,
  ctx: any,
  mapper: MessageIdMapper = defaultMessageIdMapper,
): Promise<h | null> {
  const data = segment.data || {}
  switch (segment.type) {
    case 'text':
      return h.text(String(data.text ?? ''))

    case 'at':
      if (String(data.qq) === 'all') {
        return h('at', { type: 'all' })
      } else {
        const originalUserId = await decodeStringId(data.qq, ctx)
        return h.at(originalUserId || String(data.qq || ''), data.name ? { name: String(data.name) } : undefined)
      }

    case 'image': {
      const imageUrl = normalizeMediaUrl(data.file || data.url, 'image/png', true)
      if (!imageUrl) return null
      return h.image(imageUrl)
    }

    case 'record': {
      const audioUrl = normalizeMediaUrl(data.file || data.url, 'audio/mpeg', true)
      if (!audioUrl) return null
      return h.audio(audioUrl)
    }

    case 'video': {
      const videoUrl = normalizeMediaUrl(data.file || data.url, 'video/mp4', false)
      if (!videoUrl) return null
      return h.video(videoUrl)
    }

    case 'face':
      return h('face', { id: String(data.id ?? '0') })

    case 'reply': {
      const rawId = data.id
      if (rawId === undefined || rawId === null || String(rawId).trim() === '') {
        return null
      }
      const restoredId = mapper.resolvePlatformId(rawId)
      logInfo('[onebot:msg-id] Outbound reply segment id=%s -> platformId=%s', rawId, restoredId)
      return h.quote(restoredId)
    }

    default:
      return h.text(`[${segment.type}]`)
  }
}

export function parseCQCode(message: string): CQCode[] {
  const segments: CQCode[] = []
  const regex = /\[CQ:([^,\]]+)(?:,([^\]]*))?\]/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = regex.exec(message)) !== null) {
    if (match.index > lastIndex) {
      const text = unescapeCQ(message.slice(lastIndex, match.index))
      if (text) {
        segments.push({ type: 'text', data: { text } })
      }
    }

    const type = match[1]
    const paramStr = match[2] || ''
    const data: Record<string, any> = {}

    if (paramStr) {
      const params = paramStr.split(',')
      for (const param of params) {
        const eqIndex = param.indexOf('=')
        if (eqIndex > 0) {
          const key = param.slice(0, eqIndex)
          const rawValue = param.slice(eqIndex + 1)
          data[key] = unescapeCQ(rawValue)
        }
      }
    }

    segments.push({ type, data })
    lastIndex = regex.lastIndex
  }

  if (lastIndex < message.length) {
    const text = unescapeCQ(message.slice(lastIndex))
    if (text) {
      segments.push({ type: 'text', data: { text } })
    }
  }

  return segments
}
