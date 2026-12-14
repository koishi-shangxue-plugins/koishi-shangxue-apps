import { OneBotMessage, CQCode, QQTextImageLayout } from './types'
import { logInfo, loggerError } from './index'
import {
  defaultMessageIdMapper,
  MessageIdMapper,
  MessageIdMetadata,
} from './message-id-mapper'
import {
  defaultPassiveReplyCache,
  extractMemberRole,
  isQQOfficialPlatform,
  PassiveReplyCache,
  PassiveReplyEntry,
} from './passive-reply-cache'
import { h, Session } from 'koishi'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readFile } from 'node:fs/promises'

const PURE_NON_NEGATIVE_INT_RE = /^\d+$/
const CANONICAL_POSITIVE_INT_RE = /^[1-9]\d{0,15}$/
const FALLBACK_ID_START = 1_000_000_000
const FALLBACK_MAP_MAX_SIZE = 50000

/**
 * Small bounded bidirectional fallback ID table used only when a non-numeric string ID
 * (such as an unbound QQ OpenID) cannot be found in Koishi's `binding` / `bindingchannel` tables.
 */
class FallbackNumericIdMap {
  private strToNum = new Map<string, number>()
  private numToStr = new Map<number, string>()
  private nextId = FALLBACK_ID_START

  encode(str: string): number {
    const existing = this.strToNum.get(str)
    if (existing !== undefined) {
      this.touch(str, existing)
      return existing
    }
    while (this.numToStr.has(this.nextId)) {
      this.nextId++
    }
    const id = this.nextId++
    if (this.strToNum.size >= FALLBACK_MAP_MAX_SIZE) {
      const oldestKey = this.strToNum.keys().next().value as string | undefined
      if (oldestKey !== undefined) {
        const oldestNum = this.strToNum.get(oldestKey)
        this.strToNum.delete(oldestKey)
        if (oldestNum !== undefined) this.numToStr.delete(oldestNum)
      }
    }
    this.strToNum.set(str, id)
    this.numToStr.set(id, str)
    return id
  }

  decode(num: number): string | undefined {
    const str = this.numToStr.get(num)
    if (str !== undefined) {
      this.touch(str, num)
    }
    return str
  }

  clear(): void {
    this.strToNum.clear()
    this.numToStr.clear()
    this.nextId = FALLBACK_ID_START
  }

  private touch(str: string, num: number): void {
    this.strToNum.delete(str)
    this.strToNum.set(str, num)
    this.numToStr.delete(num)
    this.numToStr.set(num, str)
  }
}

const fallbackUserIdMap = new FallbackNumericIdMap()
const fallbackChannelIdMap = new FallbackNumericIdMap()
const channelEncodeInflight = new Map<string, Promise<number>>()
let channelCreateChain: Promise<void> = Promise.resolve()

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

export interface SendWithSessionOptions {
  onQQReference?: (selfId: string, channelId: string, referenceId: string) => void
  autoPassiveReply?: boolean
  passiveReplyCache?: PassiveReplyCache
  hasExplicitReply?: boolean
  explicitReplyMessageId?: string
  qqTextImageLayout?: QQTextImageLayout
}

export function generateId(): string {
  return Math.random().toString(36).substring(2) + Date.now().toString(36)
}

/**
 * Strictly converts a string or number to a non-negative safe integer (`int64` JSON safe range).
 * Unlike `parseInt`, strings with trailing non-digits (e.g. hex OpenIDs like `"9A8B..."`) are rejected.
 */
export function toSafeNumericId(value: string | number | null | undefined, fallback = 0): number {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : fallback
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (PURE_NON_NEGATIVE_INT_RE.test(trimmed)) {
      const parsed = Number(trimmed)
      if (Number.isSafeInteger(parsed) && parsed >= 0) {
        return parsed
      }
    }
  }
  return fallback
}

/**
 * Normalizes `self_id` into a JSON `number` (`int64` safe).
 * Pure numeric strings are converted directly; non-numeric IDs are mapped deterministically.
 */
export function normalizeSelfId(selfId?: string | number | null): number {
  const parsed = toSafeNumericId(selfId, -1)
  if (parsed > 0) return parsed
  if (selfId === undefined || selfId === null || String(selfId).trim() === '') return 0

  const str = String(selfId)
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    hash = ((hash * 31) + str.charCodeAt(i)) >>> 0
  }
  return 100_000_000 + (hash % 899_999_999)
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

function detectMimeFromBase64(base64: string, defaultMimeType: string): string {
  if (defaultMimeType.startsWith('image/')) {
    if (base64.startsWith('iVBORw0KGgo')) return 'image/png'
    if (base64.startsWith('/9j/')) return 'image/jpeg'
    if (base64.startsWith('R0lGOD')) return 'image/gif'
    if (base64.startsWith('UklGR')) return 'image/webp'
    if (base64.startsWith('Qk')) return 'image/bmp'
    return defaultMimeType
  }
  if (defaultMimeType.startsWith('audio/')) {
    if (base64.startsWith('IyFTSUxL')) return 'audio/amr'
    if (base64.startsWith('UklGR')) return 'audio/wav'
    if (base64.startsWith('T2dnUw')) return 'audio/ogg'
    if (base64.startsWith('SUQz') || base64.startsWith('//')) return 'audio/mpeg'
    return defaultMimeType
  }
  return defaultMimeType
}

function windowsPathToFileUrl(winPath: string): string {
  const normalized = winPath.replace(/\\/g, '/')
  const drive = normalized.slice(0, 2)
  const rest = normalized
    .slice(2)
    .split('/')
    .map(segment => encodeURIComponent(segment))
    .join('/')
  return `file:///${drive}${rest.startsWith('/') ? rest : `/${rest}`}`
}

/**
 * Normalizes OneBot media `file` / `url` values (`base64://`, `data:`, `http(s)://`, `file://`, or local paths)
 * into a URL format understood by Koishi & `@satorijs/adapter-qq`.
 */
export function normalizeMediaUrl(
  rawUrl: string | undefined | null,
  defaultMimeType: string,
  detectMime = true,
): string {
  if (!rawUrl || typeof rawUrl !== 'string') return ''
  const trimmed = rawUrl.trim()
  if (!trimmed) return ''

  if (trimmed.startsWith('base64://')) {
    const cleaned = trimmed.slice('base64://'.length).replace(/\s+/g, '')
    const mimeType = detectMime ? detectMimeFromBase64(cleaned, defaultMimeType) : defaultMimeType
    return `data:${mimeType};base64,${cleaned}`
  }

  if (trimmed.startsWith('data:')) {
    const base64Marker = ';base64,'
    const idx = trimmed.indexOf(base64Marker)
    if (idx !== -1) {
      const header = trimmed.slice(0, idx + base64Marker.length)
      const body = trimmed.slice(idx + base64Marker.length).replace(/\s+/g, '')
      return `${header}${body}`
    }
    return trimmed
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed
  }

  if (trimmed.startsWith('file://')) {
    // Normalize Windows paths such as `file://C:\foo\bar.png`, `file://C:/foo/bar.png`, or `file:///C:\foo\bar.png`
    const rest = trimmed.slice('file://'.length)
    if (/^[a-zA-Z]:[\\/]/.test(rest)) {
      return windowsPathToFileUrl(rest)
    }
    if (/^\/[a-zA-Z]:[\\/]/.test(rest) && rest.includes('\\')) {
      return windowsPathToFileUrl(rest.slice(1))
    }
    return trimmed
  }

  // Raw Windows drive path (e.g. `C:\path\to\file.png`)
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    return windowsPathToFileUrl(trimmed)
  }

  // POSIX absolute path (`/tmp/file.png`)
  if (trimmed.startsWith('/')) {
    try {
      return pathToFileURL(trimmed).href
    } catch {
      return trimmed
    }
  }

  return trimmed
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
      if (rawId && PURE_NON_NEGATIVE_INT_RE.test(rawId)) {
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
 * it explicitly contains a `reply` segment, returning its restored platform message ID if so.
 */
export function extractExplicitReplyId(
  message: string | OneBotMessage[],
  mapper: MessageIdMapper = defaultMessageIdMapper,
  autoEscape = false,
): string | undefined {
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
      const resolved = mapper.resolvePlatformId(seg.data.id)
      if (resolved) return resolved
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

export async function encodeStringId(stringId: string, ctx: any): Promise<number> {
  if (stringId === undefined || stringId === null || String(stringId).trim() === '') {
    return 0
  }
  const normalized = String(stringId)

  if (ctx?.database && typeof ctx.database.get === 'function') {
    try {
      const bindings = await ctx.database.get('binding', {
        pid: normalized,
      })

      if (bindings.length > 0 && bindings[0].aid !== undefined && bindings[0].aid !== null) {
        const aid = toSafeNumericId(bindings[0].aid, -1)
        if (aid > 0) return aid
      }
    } catch (error) {
      loggerError('Error in encodeStringId:', error)
    }
  }

  if (CANONICAL_POSITIVE_INT_RE.test(normalized)) {
    const parsed = Number(normalized)
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      return parsed
    }
  }

  return fallbackUserIdMap.encode(normalized)
}

export async function decodeStringId(id: number | string, ctx: any): Promise<string> {
  if (id === undefined || id === null) return ''

  let aid: number
  if (typeof id === 'string') {
    const trimmed = id.trim()
    if (!PURE_NON_NEGATIVE_INT_RE.test(trimmed)) {
      return trimmed
    }
    aid = Number(trimmed)
    if (!Number.isSafeInteger(aid)) {
      return trimmed
    }
  } else {
    aid = id
    if (!Number.isSafeInteger(aid)) {
      return 'unknown'
    }
  }

  if (ctx?.database && typeof ctx.database.get === 'function') {
    try {
      const bindings = await ctx.database.get('binding', {
        aid,
      })

      if (bindings.length > 0 && bindings[0].pid) {
        return String(bindings[0].pid)
      }
    } catch (error) {
      loggerError('Error in decodeStringId:', error)
    }
  }

  const fallback = fallbackUserIdMap.decode(aid)
  if (fallback !== undefined) {
    return fallback
  }

  return String(aid)
}

export async function encodeChannelId(channelId: string, ctx: any): Promise<number> {
  if (channelId === undefined || channelId === null || String(channelId).trim() === '') {
    return 0
  }
  const normalized = String(channelId)

  if (ctx?.database && typeof ctx.database.get === 'function') {
    const inflight = channelEncodeInflight.get(normalized)
    if (inflight) {
      return inflight
    }

    const work = (async (): Promise<number> => {
      try {
        const bindings = await ctx.database.get('bindingchannel', {
          channelId: normalized,
        })
        if (bindings.length > 0 && bindings[0].aid !== undefined && bindings[0].aid !== null) {
          const aid = toSafeNumericId(bindings[0].aid, -1)
          if (aid > 0) return aid
        }

        // Serialize new row creation to prevent unique-key races on concurrent messages
        let createdAid = 0
        const prev = channelCreateChain
        let release!: () => void
        channelCreateChain = new Promise<void>(resolve => { release = resolve })
        await prev
        try {
          const recheck = await ctx.database.get('bindingchannel', {
            channelId: normalized,
          })
          if (recheck.length > 0 && recheck[0].aid !== undefined && recheck[0].aid !== null) {
            const aid = toSafeNumericId(recheck[0].aid, -1)
            if (aid > 0) return aid
          }

          const existingChannels = await ctx.database.get('bindingchannel', {})
          const maxId = existingChannels.length > 0
            ? Math.max(...existingChannels.map((row: any) => toSafeNumericId(row.aid, 0)))
            : 0
          createdAid = maxId + 1

          await ctx.database.create('bindingchannel', {
            channelId: normalized,
            aid: createdAid,
            createdAt: new Date(),
            updatedAt: new Date(),
          })
          return createdAid
        } finally {
          release()
        }
      } catch (error) {
        loggerError('Error in encodeChannelId:', error)
        if (CANONICAL_POSITIVE_INT_RE.test(normalized)) {
          const parsed = Number(normalized)
          if (Number.isSafeInteger(parsed) && parsed > 0) return parsed
        }
        return fallbackChannelIdMap.encode(normalized)
      } finally {
        channelEncodeInflight.delete(normalized)
      }
    })()

    channelEncodeInflight.set(normalized, work)
    return work
  }

  if (CANONICAL_POSITIVE_INT_RE.test(normalized)) {
    const parsed = Number(normalized)
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      return parsed
    }
  }

  return fallbackChannelIdMap.encode(normalized)
}

export async function decodeChannelId(id: number | string, ctx: any): Promise<string> {
  if (id === undefined || id === null) return ''

  let aid: number
  if (typeof id === 'string') {
    const trimmed = id.trim()
    if (!PURE_NON_NEGATIVE_INT_RE.test(trimmed)) {
      return trimmed
    }
    aid = Number(trimmed)
    if (!Number.isSafeInteger(aid)) {
      return trimmed
    }
  } else {
    aid = id
    if (!Number.isSafeInteger(aid)) {
      return 'unknown'
    }
  }

  if (ctx?.database && typeof ctx.database.get === 'function') {
    try {
      const bindings = await ctx.database.get('bindingchannel', {
        aid,
      })

      if (bindings.length > 0 && bindings[0].channelId) {
        return String(bindings[0].channelId)
      }
    } catch (error) {
      loggerError('Error in decodeChannelId:', error)
    }
  }

  const fallback = fallbackChannelIdMap.decode(aid)
  if (fallback !== undefined) {
    return fallback
  }

  return String(aid)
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

export function createHeartbeatEvent(selfId: string, platform: string, interval: number): any {
  return {
    post_type: 'meta_event',
    meta_event_type: 'heartbeat',
    time: Math.floor(Date.now() / 1000),
    self_id: normalizeSelfId(selfId),
    status: {
      app_initialized: true,
      app_enabled: true,
      app_good: true,
      online: true,
      good: true,
    },
    interval,
  }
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

const QQ_MARKDOWN_IMAGE_MAX_BYTES = 10 * 1024 * 1024
const QQ_MARKDOWN_ESCAPE_RE = /([\\`*_[\]~(#!>-])/g

export function escapeQQMarkdown(val: string): string {
  return val.replace(QQ_MARKDOWN_ESCAPE_RE, '\\$&')
}

export function detectImageMimeFromBuffer(bytes: Buffer): string | null {
  if (!bytes || bytes.length < 4) return null
  if (
    bytes.length >= 8
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
    && bytes[4] === 0x0d
    && bytes[5] === 0x0a
    && bytes[6] === 0x1a
    && bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.length >= 6) {
    const header6 = bytes.subarray(0, 6).toString('ascii')
    if (header6 === 'GIF87a' || header6 === 'GIF89a') {
      return 'image/gif'
    }
  }
  if (
    bytes.length >= 12
    && bytes.subarray(0, 4).toString('ascii') === 'RIFF'
    && bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp'
  }
  return null
}

/**
 * Checks whether the target QQ bot's `MessageEncoder` supports `koishi-plugin-adapter-qq-crack`'s
 * `<markdown>` + `data:image/...;base64,...` (`/v2/media-images`) rendering.
 * Standard `@satorijs/adapter-qq` ignores `<markdown>` elements and would otherwise emit
 * raw escaped text split across multiple messages.
 */
export function supportsQQMarkdownImageAdapter(bot: any): boolean {
  if (!bot || bot.platform !== 'qq') return false
  const encoderProto = bot.constructor?.MessageEncoder?.prototype
  if (encoderProto) {
    return typeof encoderProto.renderMarkdownDataImages === 'function'
      || typeof encoderProto.appendMarkdown === 'function'
  }
  return true
}

/**
 * Resolves a `data:image/...`, `file://...`, or `http(s)://...` image source into a clean
 * `data:image/<mime>;base64,...` URI compatible with `adapter-qq-crack`'s `/v2/media-images` uploader.
 */
export async function resolveImageToDataUri(src: string, ctx?: any): Promise<string | null> {
  if (typeof src !== 'string') return null
  const trimmed = src.trim()
  if (!trimmed) return null

  const dataMatch = /^data:image\/[\w.+-]+;base64,([\s\S]+)$/i.exec(trimmed)
  if (dataMatch) {
    const cleanedB64 = dataMatch[1].replace(/\s+/g, '')
    if (!cleanedB64 || !/^[A-Za-z0-9+/=]+$/.test(cleanedB64)) return null
    if (cleanedB64.length > Math.ceil(QQ_MARKDOWN_IMAGE_MAX_BYTES / 3) * 4) return null
    const bytes = Buffer.from(cleanedB64, 'base64')
    if (bytes.length === 0 || bytes.length > QQ_MARKDOWN_IMAGE_MAX_BYTES) return null
    const mime = detectImageMimeFromBuffer(bytes)
    if (!mime) return null
    return `data:${mime};base64,${cleanedB64}`
  }

  let bytes: Buffer | null = null
  try {
    if (/^file:\/\//i.test(trimmed)) {
      const localPath = fileURLToPath(trimmed)
      bytes = await readFile(localPath)
    } else if (/^https?:\/\//i.test(trimmed)) {
      if (ctx?.http && typeof ctx.http.file === 'function') {
        const file = await ctx.http.file(trimmed)
        if (file?.data) {
          bytes = Buffer.from(file.data)
        }
      }
      if (!bytes && typeof fetch === 'function') {
        const response = await fetch(trimmed, {
          signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(15_000)
            : undefined,
        })
        if (!response.ok) return null
        const contentLength = Number(response.headers.get('content-length') || 0)
        if (contentLength > QQ_MARKDOWN_IMAGE_MAX_BYTES) return null
        bytes = Buffer.from(await response.arrayBuffer())
      }
    }
  } catch (error) {
    logInfo(
      '[onebot:qq-markdown] Failed to read image source for Markdown conversion (%s): %s',
      trimmed.slice(0, 120),
      error instanceof Error ? error.message : String(error),
    )
    return null
  }

  if (!bytes || bytes.length === 0 || bytes.length > QQ_MARKDOWN_IMAGE_MAX_BYTES) {
    return null
  }
  const mime = detectImageMimeFromBuffer(bytes)
  if (!mime) {
    logInfo('[onebot:qq-markdown] Unsupported image format for QQ Markdown upload (%s)', trimmed.slice(0, 120))
    return null
  }
  return `data:${mime};base64,${bytes.toString('base64')}`
}

/**
 * Determines whether a mixed text+image message on `platform === 'qq'` requires native Markdown
 * to preserve the plugin's original element order in a single bubble:
 * - Single-image `[quote?, img, text...]` (image BEFORE text) is already rendered in exact order
 *   by QQ's native `msg_type: 7` (MEDIA) bubble, so it returns `false`.
 * - Text BEFORE image (e.g. `[text, img]`, `[text, img, text]`) or multi-image mixed with text
 *   cannot be rendered in original order by `msg_type: 7`, so it returns `true`.
 */
export function shouldUseQQMarkdownLayout(elements: any[]): boolean {
  if (!Array.isArray(elements) || elements.length < 2) return false

  let imageCount = 0
  let hasNonEmptyInline = false
  let sawInlineBeforeImage = false

  for (const el of elements) {
    if (!el || typeof el !== 'object') return false
    const type = el.type
    if (type === 'quote' || type === 'passive') {
      continue
    }
    if (type === 'img' || type === 'image') {
      const src = el.attrs?.src || el.attrs?.url
      if (typeof src !== 'string' || !src.trim()) return false
      imageCount++
    } else if (type === 'text') {
      const hasContent = String(el.attrs?.content ?? '').trim().length > 0
      if (hasContent) {
        hasNonEmptyInline = true
        if (imageCount === 0) {
          sawInlineBeforeImage = true
        }
      }
    } else if (type === 'at') {
      hasNonEmptyInline = true
      if (imageCount === 0) {
        sawInlineBeforeImage = true
      }
    } else if (type === 'br') {
      continue
    } else {
      return false
    }
  }

  if (imageCount === 0 || !hasNonEmptyInline) return false
  if (imageCount === 1 && !sawInlineBeforeImage) return false
  return true
}

/**
 * Converts a mixed text+image element array into `[...controlElements, h('markdown', children)]`
 * preserving the exact original element order, with images resolved to `data:image/...;base64,...`
 * URIs so `adapter-qq-crack` uploads them via `/v2/media-images` into a single `msg_type: 2` bubble.
 * Returns `null` if conversion is unnecessary or any image cannot be resolved.
 */
export async function buildQQMarkdownTextImageElements(
  elements: any[],
  ctx?: any,
): Promise<any[] | null> {
  if (!shouldUseQQMarkdownLayout(elements)) return null

  const controlElements: any[] = []
  const mdChildren: h[] = []
  let pendingText = ''
  let lastWasImage = false

  for (const el of elements) {
    const type = el.type
    if (type === 'quote' || type === 'passive') {
      controlElements.push(el)
      continue
    }

    if (type === 'text') {
      const normalized = String(el.attrs?.content ?? '').replace(/\r\n?/g, '\n')
      if (!normalized) continue
      const escaped = escapeQQMarkdown(normalized)
      if (lastWasImage && pendingText.length === 0 && !escaped.startsWith('\n')) {
        pendingText += '\n'
      }
      pendingText += escaped
      lastWasImage = false
      continue
    }

    if (type === 'br') {
      pendingText += '\n'
      lastWasImage = false
      continue
    }

    if (type === 'at') {
      const mention = el.attrs?.type === 'all'
        ? '@everyone'
        : (el.attrs?.id ? `<@${el.attrs.id}>` : '')
      if (!mention) continue
      if (lastWasImage && pendingText.length === 0) {
        pendingText += '\n'
      }
      pendingText += mention
      lastWasImage = false
      continue
    }

    if (type === 'img' || type === 'image') {
      const src = String(el.attrs?.src || el.attrs?.url || '')
      const dataUri = await resolveImageToDataUri(src, ctx)
      if (!dataUri) return null

      if (pendingText.length > 0) {
        if (!pendingText.endsWith('\n')) {
          pendingText += '\n'
        }
        mdChildren.push(h.text(pendingText))
        pendingText = ''
      } else if (lastWasImage) {
        mdChildren.push(h.text('\n'))
      }

      const imgAttrs: Record<string, any> = { src: dataUri }
      if (el.attrs?.alt) imgAttrs.alt = el.attrs.alt
      mdChildren.push(h('img', imgAttrs))
      lastWasImage = true
    }
  }

  if (pendingText.length > 0) {
    mdChildren.push(h.text(pendingText))
  }

  if (mdChildren.length === 0) return null
  return [...controlElements, h('markdown', mdChildren)]
}

/**
 * Both `@satorijs/adapter-qq` and `koishi-plugin-adapter-qq-crack` use an image-before-text
 * (`先图后文`) `QQMessageEncoder`: visiting an `<img>` flushes any preceding text as a separate
 * message. For single-image + text messages on `platform === 'qq'`, placing the image before
 * text (while preserving leading `quote`/`passive` control elements) lets QQ send both media
 * and text together in one single `msg_type: 7` message bubble.
 */
export function normalizeQQMediaTextElements(elements: any[]): any[] {
  if (!Array.isArray(elements) || elements.length < 2) return elements

  const controlElements: any[] = []
  const imageElements: any[] = []
  const inlineElements: any[] = []
  let sawTextBeforeImage = false

  for (const el of elements) {
    if (!el || typeof el !== 'object') return elements
    const type = el.type
    if (type === 'quote' || type === 'passive') {
      controlElements.push(el)
    } else if (type === 'img' || type === 'image') {
      imageElements.push(el)
    } else if (type === 'text' || type === 'br' || type === 'at' || type === 'face') {
      if (imageElements.length === 0) {
        const isEmptyText = type === 'text' && !String(el.attrs?.content ?? '').trim()
        if (!isEmptyText) {
          sawTextBeforeImage = true
        }
      }
      inlineElements.push(el)
    } else {
      return elements
    }
  }

  if (imageElements.length !== 1 || !sawTextBeforeImage) {
    return elements
  }

  const cleanedInline = inlineElements.map(el =>
    el.type === 'text'
      ? h.text(String(el.attrs?.content ?? ''))
      : el,
  )

  while (cleanedInline.length > 0) {
    const last = cleanedInline[cleanedInline.length - 1]
    if (last.type === 'br') {
      cleanedInline.pop()
    } else if (last.type === 'text') {
      const trimmed = String(last.attrs?.content ?? '').replace(/[\r\n]+$/, '')
      if (trimmed.length === 0) {
        cleanedInline.pop()
      } else {
        cleanedInline[cleanedInline.length - 1] = h.text(trimmed)
        break
      }
    } else {
      break
    }
  }

  if (cleanedInline.length === 0) {
    return elements
  }

  return [...controlElements, imageElements[0], ...cleanedInline]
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
  const hasExplicitReply = Boolean(options.hasExplicitReply)
  const now = Date.now()

  const explicitReplyEntry =
    hasExplicitReply && options.explicitReplyMessageId
      ? cache.getByMessageId(options.explicitReplyMessageId, now)
      : undefined

  const latestEntry = cache.getLatest(targetChannelId, targetUserId, isPrivate, now)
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
    if (hasExplicitReply) {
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
          options.explicitReplyMessageId || 'unknown',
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
  if (!hasExplicitReply && autoPassiveReply && latestEntry?.session && typeof latestEntry.session.send === 'function') {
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

export function storeRecentSession(session: any) {
  defaultPassiveReplyCache.record(session)
}

export function getRecentSessions(cache: PassiveReplyCache = defaultPassiveReplyCache) {
  return cache.getRecentSessions().map(entry => ({
    ...entry,
    timestamp: entry.receivedAt,
  }))
}

export function createLifecycleEvent(selfId: string, platform: string, subType: 'enable' | 'disable' | 'connect'): any {
  return {
    post_type: 'meta_event',
    meta_event_type: 'lifecycle',
    sub_type: subType,
    time: Math.floor(Date.now() / 1000),
    self_id: normalizeSelfId(selfId),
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

export function cqCodeToOneBotMessage(cqCodes: CQCode[]): OneBotMessage[] {
  return cqCodes.map(cq => ({
    type: cq.type,
    data: cq.data,
  }))
}

export function resetFallbackIdMaps(): void {
  fallbackUserIdMap.clear()
  fallbackChannelIdMap.clear()
}
