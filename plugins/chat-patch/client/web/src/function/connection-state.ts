// Satori 连接适配层：向现有 UI 暴露兼容的 Connector 接口。
import { reactive } from 'vue';
import { getActiveBot, getBootstrap, getLogins, type SatoriEvent } from './satori';
import { Logger, LogType } from './base';
import { isDebugMode } from './debug';
import { useAuthStore } from '../state/auth';
import type { ConnectionHistoryItem, LoginCacheElem } from './elements/system';

const HISTORY_KEY = 'chat-patch:connection-history'
export const CLIENT_MESSAGE_CACHE_LIMIT = 500
export const logger = new Logger()
export const unsupportedMethods = new Set<string>()

export function encodeKeyPart(value: string): string {
  return encodeURIComponent(value)
}

function getChannelKind(value: unknown): 'group' | 'direct' | 'unknown' {
  if (typeof value === 'number') {
    if (value === 0) return 'group'
    if (value === 1) return 'direct'
    return 'unknown'
  }
  if (typeof value === 'string' && value !== '') {
    const num = Number(value)
    if (Number.isFinite(num)) {
      if (num === 0) return 'group'
      if (num === 1) return 'direct'
      return 'unknown'
    }
    const lower = value.toLowerCase()
    if (['text', 'group', 'room', 'chat', 'channel'].includes(lower)) return 'group'
    if (lower === 'direct' || lower === 'private') return 'direct'
  }
  return 'unknown'
}

export function isGroupMessage(msg: Record<string, unknown>): boolean {
  const kind = getChannelKind(msg.channel_type)
  if (kind !== 'unknown') return kind === 'group'
  const messageType = getString(msg.message_type)
  if (messageType) return messageType === 'group'
  return Boolean(msg.group_id)
}

export function isPrivateMessage(msg: Record<string, unknown>): boolean {
  const kind = getChannelKind(msg.channel_type)
  if (kind !== 'unknown') return kind === 'direct'
  const messageType = getString(msg.message_type)
  if (messageType) return messageType === 'private'
  return !Boolean(msg.group_id)
}

export function identityDebug(...args: unknown[]) {
  if (isDebugMode()) {
    console.log('[chat-patch-identity]', ...args)
  }
}

interface CachedIdentityInfo {
  name: string
  avatar: string
  raw: Record<string, unknown>
}

export const identityInfoCache = new Map<string, CachedIdentityInfo>()
export const identityInflight = new Set<string>()

export function identityCacheKey(prefix: string, platform: string, selfId: string, id: string) {
  return [prefix, platform, selfId, id].map(encodeKeyPart).join(':')
}

export function markIdentityLookup(key: string, _hasAvatar: boolean, info?: CachedIdentityInfo) {
  // 缺失也记录一次，避免同一会话内反复回源
  identityInfoCache.set(key, info ?? { name: '', avatar: '', raw: {} })
}

export function hasIdentityData(info: CachedIdentityInfo | undefined): boolean {
  // 未查询过时允许回源；只有明确空结果才跳过
  return !info || Boolean(info.name || info.avatar)
}

export function getCachedUserAvatar(platform: string, selfId: string, userId: string): string {
  if (userId === selfId) {
    const login = getLogins().find((item) => {
      return item.platform === platform && item.selfId === selfId
    })
    if (hasUsableAvatar(login?.avatar)) return getString(login.avatar)
  }
  const info = identityInfoCache.get(identityCacheKey('user', platform, selfId, userId))
  return hasUsableAvatar(info?.avatar) ? getString(info.avatar) : ''
}
export const pendingBotEvents = new Map<string, SatoriEvent[]>()

export function botEventKey(platform: string, selfId: string) {
  return [platform, selfId].map(encodeKeyPart).join(':')
}

export function isActiveBot(bot: { platform: string; selfId: string }) {
  const active = getActiveBot()
  return Boolean(active && active.platform === bot.platform && active.selfId === bot.selfId)
}

export function isCurrentBotEvent(event: SatoriEvent) {
  const active = getActiveBot()
  return Boolean(
    active &&
    event.platform === active.platform &&
    event.selfId === active.selfId,
  )
}

function readHistory(): ConnectionHistoryItem[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    const parsed = raw ? JSON.parse(raw) as unknown : []
    return Array.isArray(parsed) ? parsed as ConnectionHistoryItem[] : []
  } catch {
    return []
  }
}

export function writeHistory(history: ConnectionHistoryItem[]) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history))
}

export const login: LoginCacheElem = reactive({
  quickLogin: null,
  address: '',
  token: '',
  status: false,
  creating: false,
  connectionHistory: readHistory(),
})

export function appendAccessToken(url: string, token?: string): string {
  if (!token) return url
  const separator = url.includes('?') ? '&' : '?'
  return `${url}${separator}access_token=${encodeURIComponent(token)}`
}

export function decodeStoredToken(token: string): string {
  return token
}

export function setJsonMap() {
  const authStore = useAuthStore()
  authStore.jsonMap = {
    version_info: '$.data',
    login_info: {
      uin: '$.data.user_id',
      nickname: '$.data.nickname',
    },
    message_list: {
      name: 'get_group_msg_history',
      private_name: 'get_friend_msg_history',
      source: '$.data.messages[*]',
      type: '$.data',
      pagerType: 'full',
      message_value: {
        image: { url: '$.file' },
      },
      list: {
        message_id: '/message_id',
        message_type: '/message_type',
        time: '/time',
        group_id: '/group_id',
        sender: '/sender',
        message: '/message',
        raw_message: '/raw_message',
      },
    },
    message_info: {
      message_id: '$.message_id',
      private_id: '$.user_id',
      group_id: '$.group_id',
      target_id: '$.target_id',
      sender: '$.sender.user_id',
    },
  }
}

function pickAvatar(entity: Record<string, unknown>, root: Record<string, unknown>): string {
  return getString(entity.avatar)
    || getString(root.avatar)
    || getString(entity.avatar_url)
    || getString(root.avatar_url)
    || getString(entity.avatarUrl)
    || getString(root.avatarUrl)
    || getString(entity.icon)
    || getString(root.icon)
}

export function hasUsableAvatar(value: unknown): boolean {
  const avatar = getString(value)
  if (!avatar || avatar === '/img/icons/icon.svg') return false
  if (avatar.includes('/proxy/chatfile') || avatar.includes('proxy/chatfile')) {
    try {
      const parsed = new URL(avatar, location.origin)
      return Boolean(parsed.searchParams.get('url'))
    } catch {
      return false
    }
  }
  return true
}

export function contactId(item: unknown): string {
  const obj = getObject(item)
  const raw = String(obj.user_id ?? obj.group_id ?? obj.id ?? '')
  if (obj.user_id) return raw
  return normalizeGroupId(raw)
}

export function normalizeGroupId(value: string): string {
  return String(value)
}

function contactName(item: unknown): string {
  const obj = getObject(item)
  return String(obj.nickname ?? obj.remark ?? obj.group_name ?? obj.name ?? '')
}

function contactCachePayload(item: unknown): Record<string, unknown> {
  const obj = getObject(item)
  return {
    id: contactId(obj),
    name: contactName(obj),
    channelId: getString(obj.channel_id) || getString(obj.channelId) || undefined,
    guildId: getString(obj.guild_id) || getString(obj.guildId) || undefined,
    raw: item,
  }
}

export async function requestContactCache(params: {
  platform: string
  selfId: string
  type: string
  groupId?: string
  userId?: string
  contacts?: Record<string, unknown>[]
  append?: boolean
}) {
  if (!params.platform || !params.selfId || !params.type) {
    logger.add(
      LogType.ERR,
      `缓存请求缺少参数: ${params.platform}/${params.selfId}/${params.type}`,
    )
    return { contacts: [] }
  }
  const info = await getBootstrap()
  const basePath = info.basePath || '/chat-patch'
  const method = params.contacts ? 'POST' : 'GET'
  const query = new URLSearchParams()
  if (method === 'GET') {
    query.set('platform', params.platform)
    query.set('selfId', params.selfId)
    query.set('type', params.type)
    if (params.groupId) query.set('groupId', params.groupId)
    if (params.userId) query.set('userId', params.userId)
  }
  const url = `${location.origin}${basePath}/api/cache${method === 'GET' ? `?${query.toString()}` : ''}`
  const response = await fetch(url, {
    method,
    headers: params.contacts ? { 'Content-Type': 'application/json' } : undefined,
    body: params.contacts ? JSON.stringify(params) : undefined,
  })
  if (!response.ok) {
    throw new Error(`缓存 API 返回 ${response.status}`)
  }
  return response.json() as Promise<Record<string, unknown>>
}

// 收消息时查询单条身份缓存；后端未命中会自动回源并写库
export async function requestIdentityCache(params: {
  platform: string
  selfId: string
  type: 'user' | 'group'
  id: string
  guildId?: string
  channelId?: string
  channelType?: unknown
  name?: string
  avatar?: string
}): Promise<Record<string, unknown> | null> {
  if (!params.platform || !params.selfId || !params.id) return null
  const info = await getBootstrap()
  const basePath = info.basePath || '/chat-patch'
  const query = new URLSearchParams({
    platform: params.platform,
    selfId: params.selfId,
    type: params.type,
    [params.type === 'user' ? 'userId' : 'groupId']: params.id,
  })
  if (params.guildId) query.set('guildId', params.guildId)
  if (params.channelId) query.set('channelId', params.channelId)
  if (params.channelType !== undefined && params.channelType !== null) {
    query.set('channelType', String(params.channelType))
  }
  if (params.name) query.set('name', params.name)
  if (params.avatar) query.set('avatar', params.avatar)

  const response = await fetch(`${location.origin}${basePath}/api/cache?${query.toString()}`)
  if (!response.ok) {
    throw new Error(`身份缓存 API 返回 ${response.status}`)
  }
  const text = await response.text()
  if (!text || text === 'null') return null
  try {
    const parsed = JSON.parse(text) as unknown
    return typeof parsed === 'object' && parsed !== null
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

export async function requestAllBotsCache() {
  const info = await getBootstrap()
  const basePath = info.basePath || '/chat-patch'
  const response = await fetch(`${location.origin}${basePath}/api/cache/all`)
  if (!response.ok) {
    throw new Error(`全部缓存 API 返回 ${response.status}`)
  }
  return response.json() as Promise<{ bots: unknown[] }>
}

async function saveContactCache(
  action: string,
  data: unknown,
  bot?: { platform: string; selfId: string } | null,
) {
  const active = bot ?? getActiveBot()
  if (!active || !Array.isArray(data)) return
  const type = action === 'get_friend_list' ? 'friend' : 'group'
  const contacts = data.map(contactCachePayload)
  await requestContactCache({
    platform: active.platform,
    selfId: active.selfId,
    type,
    contacts,
  })
}

export async function appendContactCache(
  type: string,
  item: unknown,
  bot?: { platform: string; selfId: string } | null,
) {
  const active = bot ?? getActiveBot()
  if (!active) return
  const contact = contactCachePayload(item)
  if (!contact.id) return
  await requestContactCache({
    platform: active.platform,
    selfId: active.selfId,
    type,
    contacts: [contact],
    append: true,
  })
}

export function getString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

// Satori 部分操作只返回纯文本成功标识（例如 OK），不需要进入 OneBot 风格事件分发
export function isPlainSuccessText(data: unknown): boolean {
  return typeof data === 'string' && !data.trim().startsWith('{') && !data.trim().startsWith('[')
}

export function getObject(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
}
