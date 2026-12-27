import { h, Session, type Context } from 'koishi'
import { logInfo } from '../index'
import { CQCode, OneBotMessage } from '../types'
import { defaultMessageIdMapper, MessageIdMapper, MessageIdMetadata } from './message-id-mapper'
import { extractMemberRole } from './passive-reply-cache'
import { ID_BASE, conversationKey, decodeStringId, encodeStringId, encodeChannelId, normalizeSelfId, Route } from './ids'
import { normalizeMediaUrl } from './media'

export interface SessionEventOptions {
  messageIdMapper?: MessageIdMapper
}

export interface ElementsToOneBotOptions {
  route?: Route
  loginId?: number
  stripSelfMention?: boolean
  selfId?: string
  botUserId?: string
  messageIdMapper?: MessageIdMapper
}

export interface OneBotToElementsOptions {
  autoEscape?: boolean
  route?: Route
  loginId?: number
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
      parts.push(escapeCQText(String(segment.data?.text ?? '')))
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
      return await createMessageEvent(session, baseEvent, ctx, mapper)

    case 'friend-request':
      return await createFriendRequestEvent(session, baseEvent, ctx, mapper)

    case 'guild-member-request':
      return await createGroupRequestEvent(session, baseEvent, ctx, mapper)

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
  mapper: MessageIdMapper,
): Promise<any> {
  const isGroupMessage = !session.isDirect && Boolean(session.channelId || session.guildId)
  const userId = session.userId && session.userId === session.selfId
    ? baseEvent.self_id : await encodeStringId(session.userId || '', ctx, session)
  const route = sessionRoute(session)
  const messageSegments = await elementsToOneBotMessage(session.elements || [], ctx, session.platform, {
    route,
    loginId: baseEvent.self_id,
    stripSelfMention: session.stripped?.atSelf,
    selfId: session.selfId,
    botUserId: session.bot?.user?.id,
    messageIdMapper: mapper,
  })
  const quoteId = session.quote?.id || session.quote?.messageId
  if (quoteId && !messageSegments.some(seg => seg.type === 'reply')) {
    messageSegments.unshift({ type: 'reply', data: { id: mapQuote(mapper, route, String(quoteId)) } })
  }
  if (!session.elements?.length) {
    const content = session.event?.message?.content ?? session.content
    if (content) messageSegments.push({ type: 'text', data: { text: String(content) } })
  }
  const rawMessage = oneBotSegmentsToRawMessage(messageSegments)

  const nickname = String(
    session.author?.nick ||
    session.author?.name ||
    session.username ||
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
    ...route,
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
    ...baseEvent,
  }

  if (isGroupMessage) {
    const groupId = session.channelId || session.guildId || ''
    event.group_id = await encodeChannelId(groupId, ctx, session)
  }

  return event
}

async function createFriendRequestEvent(session: Session, baseEvent: any, ctx: any, mapper: MessageIdMapper): Promise<any> {
  const userId = await encodeStringId(session.userId || '', ctx, session)
  return {
    ...baseEvent,
    post_type: 'request',
    request_type: 'friend',
    sub_type: '',
    user_id: userId,
    comment: String(session.content || ''),
    flag: String(mapper.toNumeric(session.messageId, { ...sessionRoute(session), requestType: 'friend' })),
  }
}

async function createGroupRequestEvent(session: Session, baseEvent: any, ctx: any, mapper: MessageIdMapper): Promise<any> {
  const userId = await encodeStringId(session.userId || '', ctx, session)
  const groupId = await encodeChannelId(session.channelId || session.guildId || '', ctx, session)
  return {
    ...baseEvent,
    post_type: 'request',
    request_type: 'group',
    sub_type: 'add',
    user_id: userId,
    group_id: groupId,
    comment: String(session.content || ''),
    flag: String(mapper.toNumeric(session.messageId, { ...sessionRoute(session), requestType: 'group' })),
  }
}

async function createMessageDeleteEvent(
  session: Session,
  baseEvent: any,
  ctx: any,
  mapper: MessageIdMapper,
): Promise<any> {
  const userId = await encodeStringId(session.userId || '', ctx, session)
  const operatorId = await encodeStringId(session.operatorId || session.userId || '', ctx, session)
  const messageId = mapper.toNumeric(session.messageId, sessionRoute(session))
  const groupKey = session.channelId || session.guildId
  const groupPart = (!session.isDirect && groupKey)
    ? { group_id: await encodeChannelId(groupKey, ctx, session) }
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
  const userId = await encodeStringId(session.userId || '', ctx, session)
  const operatorId = await encodeStringId(session.operatorId || session.userId || '', ctx, session)
  const groupId = await encodeChannelId(session.channelId || session.guildId || '', ctx, session)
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

function sessionRoute(session: Session): Route {
  return {
    platform: session.platform, selfId: session.selfId,
    channelId: session.channelId || (session.isDirect ? '' : session.guildId),
    guildId: session.guildId, userId: session.userId, isDirect: !!session.isDirect,
  }
}

function mapQuote(mapper: MessageIdMapper, route: Route, id: string) {
  const original = mapper.resolveReference(route, id)
  // A quoted author may differ from the current sender.
  return mapper.toNumeric(original, {
    platform: route.platform, selfId: route.selfId, channelId: route.channelId, guildId: route.guildId,
    isDirect: route.isDirect, userId: route.isDirect ? route.userId : undefined,
  }, false)
}

function getMemberRole(session: Session): 'owner' | 'admin' | 'member' {
  return extractMemberRole(session.event?.member?.roles ?? session.author?.roles)
}

export async function elementsToOneBotMessage(
  elements: h[],
  ctx: any,
  platform?: string,
  options: ElementsToOneBotOptions = {},
): Promise<OneBotMessage[]> {
  const result: OneBotMessage[] = []
  const mapper = options.messageIdMapper ?? defaultMessageIdMapper
  const route = options.route ?? { platform, selfId: options.selfId }
  const selfIds = [options.selfId, options.botUserId].filter(Boolean)
  let strip = !!options.stripSelfMention
  for (const element of elements || []) {
    if (!element) continue
    if (strip && element.type === 'at' && selfIds.includes(element.attrs.id)) {
      strip = false
      continue
    }
    const segment = await elementToSegment(element, ctx, mapper, route, options)
    if (!segment) continue
    if (element.type === 'text' && options.stripSelfMention && !result.length && !strip) {
      segment.data.text = segment.data.text.replace(/^[\s\u200b]+/, '')
      if (!segment.data.text) continue
    }
    strip = false
    result.push(segment)
  }
  return result
}

async function elementToSegment(
  element: h,
  ctx: any,
  mapper: MessageIdMapper,
  route: Route,
  options: ElementsToOneBotOptions,
): Promise<OneBotMessage | null> {
  switch (element.type) {
    case 'forward':
    case 'onebot:forward': {
      const id = String(element.attrs?.id ?? element.attrs?.resid ?? '')
      if (!id) return null
      return forwardSegment(mapper, route, id)
    }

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
        const encodedId = options.loginId && [options.selfId, options.botUserId].includes(rawId)
          ? options.loginId : await encodeStringId(rawId, ctx, route)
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
      const mappedId = mapQuote(mapper, route, String(rawId))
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

export function forwardSegment(mapper: MessageIdMapper, route: Route, id: string): OneBotMessage {
  const mapped = mapper.toNumeric(id, { ...route, forwardResource: id })
  return { type: 'forward', data: { id: String(mapped) } }
}

function restoreMessage(id: string | number, options: OneBotToElementsOptions) {
  const entry = (options.messageIdMapper ?? defaultMessageIdMapper).getEntry(id)
  if (!entry || entry.meta?.requestType || entry.meta?.forwardResource) throw new Error('Unknown or expired message ID')
  if (options.route && (!entry.meta || conversationKey(entry.meta) !== conversationKey(options.route))) {
    throw new Error('The quoted message belongs to a different conversation')
  }
  return entry.platformId
}

async function restoreUser(id: string | number, ctx: any, options: OneBotToElementsOptions) {
  if (options.loginId && String(id) === String(options.loginId) && options.route) return options.route.selfId
  return decodeStringId(id, ctx, options.route)
}

export async function oneBotMessageToElements(
  message: string | OneBotMessage[],
  ctx: any,
  options: OneBotToElementsOptions = {},
): Promise<h[]> {
  if (typeof message === 'string') {
    if (options.autoEscape || !message.includes('[CQ:')) {
      return [h.text(message)]
    }
    const parsedSegments = parseCQCode(message)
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
        const nodeElements = await processForwardNode(segment, ctx, options)
        messageElements.push(...nodeElements)
      } else {
        const element = await segmentToElement(segment, ctx, options)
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
    const element = await segmentToElement(segment, ctx, options)
    if (element) {
      elements.push(element)
    }
  }

  return elements
}

async function processForwardNode(
  segment: OneBotMessage,
  ctx: Context,
  options: OneBotToElementsOptions,
): Promise<h[]> {
  const data = segment.data
  if (!data) throw new Error('Missing forward node')
  if (data.content == null && data.id != null) {
    // OneBot 编码器通过 message.id 发送原生引用节点。
    return [h('message', { id: restoreMessage(data.id, options) })]
  }
  const content = await oneBotMessageToElements(data.content, ctx, options)
  if (!content.length) throw new Error('Empty forward node')
  const userId = data.uin ?? data.user_id ?? options.loginId
  const id = Number(userId) >= ID_BASE || String(userId) === String(options.loginId)
    ? await restoreUser(userId, ctx, options) : String(userId ?? '')
  const name = String(data.name ?? data.nickname ?? '')
  const time = toUnixSeconds(data.time) * 1000
  // 同时兼容读取 message 属性和读取 author 子元素的编码器。
  return [h('message', { userId: id, nickname: name, time }, [h('author', { id, name, time }), ...content])]
}

async function segmentToElement(
  segment: OneBotMessage,
  ctx: any,
  options: OneBotToElementsOptions,
): Promise<h | null> {
  const data = segment.data || {}
  switch (segment.type) {
    case 'text':
      return h.text(String(data.text ?? ''))

    case 'at':
      if (String(data.qq) === 'all') {
        return h('at', { type: 'all' })
      } else {
        const originalUserId = await restoreUser(data.qq, ctx, options)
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
      const restoredId = restoreMessage(rawId, options)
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
