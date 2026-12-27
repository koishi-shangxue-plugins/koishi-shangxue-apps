import { compareHistory, historyTime, type HistoryCursor } from './history-page'
import { getActiveBot, getBootstrap, getLogins, request } from './satori';
import { satoriEventToOneBot } from './satori-model';
import { buildForwardMessage } from './sender';
import { getMsgRawTxt } from './utils/msgUtil';
import { login, normalizeGroupId, getString, getObject } from './connection-state'

export async function fetchForwardMessage(
  platform: string,
  selfId: string,
  id: string,
  channelId?: string,
  signal?: AbortSignal,
): Promise<unknown[] | null> {
  if (!platform || !selfId || !id) return null
  const info = await getBootstrap()
  const basePath = info.basePath || '/chat-patch'
  const query = new URLSearchParams({ platform, selfId, id })
  if (channelId) query.set('channelId', channelId)
  try {
    const response = await fetch(`${location.origin}${basePath}/api/forward?${query.toString()}`, { signal })
    if (!response.ok) return null
    const data = await response.json() as unknown
    if (Array.isArray(data)) return data as unknown[]
    const obj = data as Record<string, unknown>
    if (Array.isArray(obj.messages)) return obj.messages as unknown[]
    const nested = obj.data
    if (typeof nested === 'object' && nested !== null) {
      const nestedObj = nested as Record<string, unknown>
      if (Array.isArray(nestedObj.messages)) return nestedObj.messages as unknown[]
    }
    return null
  } catch {
    return null
  }
}

export interface SendForwardResult {
  ok: boolean
  native: boolean
  messageId?: string
  channelId?: string
}

function extractFirstMessageId(data: unknown): string | undefined {
  const root = getObject(data)
  const list = Array.isArray(data)
    ? data as unknown[]
    : Array.isArray(root.data)
      ? root.data as unknown[]
      : []
  const first = list.length > 0 ? getObject(list[0]) : root
  const id = first.id ?? first.message_id
  return id == null ? undefined : String(id)
}

function extractDirectChannelId(data: unknown): string {
  const root = getObject(data)
  const nested = getObject(root.data)
  const channel = getObject(root.channel)
  const id = getString(channel.id)
    || getString(nested.id)
    || getString(root.id)
  if (!id) throw new Error('user.channel.create 未返回频道 ID')
  return id
}

export function getPrivateSendUserId(action: string, params: Record<string, unknown>): string {
  const normalized = action.replace(/^_/, '')
  const userId = params.user_id == null ? '' : String(params.user_id)
  const groupId = params.group_id == null ? '' : String(params.group_id)
  const guildId = params.guild_id == null ? '' : String(params.guild_id)
  if (normalized === 'send_private_msg') return userId
  if (normalized === 'send_msg'
    && userId
    && !groupId
    && !guildId) {
    return userId
  }
  return ''
}

export async function sendPrivateSatoriMessage(
  userId: string,
  content: string,
  guildId: string | undefined,
  active: ReturnType<typeof getActiveBot>,
  channelIdHint?: string,
): Promise<{ data: unknown; channelId: string }> {
  // 不构造前缀，优先透传前端已有的完整频道 ID
  let channelId = channelIdHint || userId
  try {
    const direct = await request('user.channel.create', { user_id: userId, guild_id: guildId }, active)
    channelId = extractDirectChannelId(direct)
  } catch {
    // 兼容未实现 createDirectChannel 的适配器，无完整频道 ID 时退回 private: 前缀私聊
    channelId = channelIdHint || (/^(?:private|direct):/i.test(userId) ? userId : `private:${userId}`)
  }
  return {
    data: await request('message.create', { channel_id: channelId, content }, active),
    channelId,
  }
}

export async function sendForwardMessage(
  platform: string,
  selfId: string,
  type: 'group' | 'user',
  id: string,
  messages: unknown[],
  channelIdHint?: string,
): Promise<SendForwardResult> {
  if (!platform || !selfId || !id || messages.length === 0) {
    return { ok: false, native: false }
  }
  // 优先走 Satori 原生合并转发，避免依赖 onebot 专属的 send-forward API
  if (platform) {
    // Satori 的 ID 是完整 string，调用方传什么就原样发什么
    const channelId = channelIdHint || id
    const content = buildForwardMessage(messages)
    if (content) {
      try {
        let finalChannelId = channelId
        if (type === 'user') {
          try {
            const direct = await request('user.channel.create', { user_id: id }, { platform, selfId })
            finalChannelId = extractDirectChannelId(direct)
          } catch {
            finalChannelId = channelIdHint || (/^(?:private|direct):/i.test(id) ? id : `private:${id}`)
          }
        }
        const data = await request('message.create', { channel_id: finalChannelId, content }, { platform, selfId })
        return {
          ok: true,
          native: true,
          messageId: extractFirstMessageId(data),
          channelId: finalChannelId,
        }
      } catch {
        // 原生路径失败时回退到旧 API，方便兼容尚未热重载的 Koishi 后端
      }
    }
  }
  const info = await getBootstrap()
  const basePath = info.basePath || '/chat-patch'
  try {
    const response = await fetch(`${location.origin}${basePath}/api/send-forward`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform, selfId, type, id, messages }),
    })
    return { ok: response.ok, native: false }
  } catch {
    return { ok: false, native: false }
  }
}

export interface SaveSelfMessagePayload {
  id?: string
  platform: string
  selfId: string
  channelId: string
  guildId?: string
  channelType: 'group' | 'user'
  messageId?: string
  content?: string
  elements?: unknown[]
  message?: unknown[]
  forwardId?: string
  forwardContent?: unknown[]
  sentAt?: number
  timestamp?: number
  timestampMs?: number
  source?: 'webui' | 'bot' | 'plugin'
  kind?: string
}

export async function saveSentSelfMessage(payload: SaveSelfMessagePayload): Promise<boolean> {
  if (!payload.platform || !payload.selfId || !payload.channelId) return false
  try {
    const info = await getBootstrap()
    const basePath = info.basePath || '/chat-patch'
    const response = await fetch(`${location.origin}${basePath}/api/self-messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    return response.ok
  } catch {
    return false
  }
}

// 把后端自消息缓存转换为前端 message_sent 结构
function selfMessageToOneBot(record: unknown): Record<string, unknown> | null {
  const obj = getObject(record)
  const platform = getString(obj.platform)
  const selfId = getString(obj.selfId)
  const channelId = getString(obj.channelId)
  const sentAt = Number(obj.sentAt ?? Date.now())
  const timestamp = Number(obj.timestamp) || Math.floor(sentAt / 1000)
  const timestampMs = Number(obj.historyTime ?? obj.timestampMs ?? sentAt)
  const messageId = getString(obj.messageId)
  const localId = getString(obj.id) || `self-${sentAt}`
  // 只按记录里的显式 channelType 判断，不根据频道 ID 前缀推断
  const channelType = getString(obj.channelType) === 'user' ? 'user' : 'group'
  if (!platform || !selfId || !channelId) return null

  const login = getLogins().find((item) => {
    return item.platform === platform && item.selfId === selfId
  })
  const forwardContent = Array.isArray(obj.forwardContent)
    ? obj.forwardContent as unknown[]
    : []
  let message = Array.isArray(obj.message)
    ? obj.message as unknown[]
    : []
  if (forwardContent.length > 0) {
    const forwardIndex = message.findIndex((segment) => getObject(segment).type === 'forward')
    if (forwardIndex >= 0) {
      const existing = getObject(message[forwardIndex])
      const existingContent = Array.isArray(existing.content) ? existing.content as unknown[] : []
      if (existingContent.length === 0) {
        message[forwardIndex] = { ...existing, content: forwardContent }
      }
    } else if (message.length === 0) {
      message = [{
        type: 'forward',
        id: messageId || localId,
        content: forwardContent,
      }]
    }
  }
  if (message.length === 0) {
    const synthetic = satoriEventToOneBot({
      type: 'send',
      platform,
      selfId,
      timestamp: sentAt,
      message: {
        content: getString(obj.content),
        elements: Array.isArray(obj.elements) ? obj.elements : undefined,
      },
      channel: {
        id: channelId,
        type: channelType === 'user' ? 1 : 0,
      },
      guild: getString(obj.guildId) ? { id: getString(obj.guildId) } : undefined,
    }, platform)
    if (Array.isArray(synthetic?.message)) {
      message = synthetic.message as unknown[]
    }
  }
  if (message.length === 0) return null

  const groupId = channelType === 'group' ? normalizeGroupId(channelId) : ''
  const userId = channelType === 'user' ? channelId : ''
  const guildId = getString(obj.guildId)
  const fallbackId = messageId || `self-${localId}`
  const rawMessage = getString(obj.content) || getMsgRawTxt({ message })
  const msg: Record<string, unknown> = {
    platform,
    self_id: selfId,
    post_type: 'message_sent',
    message_type: channelType === 'group' ? 'group' : 'private',
    channel_type: channelType === 'group' ? 0 : 1,
    message_id: fallbackId,
    fake_message_id: localId,
    user_id: groupId ? '' : userId,
    group_id: groupId || undefined,
    channel_id: channelId,
    guild_id: guildId || undefined,
    target_id: selfId,
    timestamp,
    time: timestamp,
    local_time: timestampMs,
    timestamp_ms: timestampMs,
    time_ms: timestampMs,
    sender: {
      user_id: selfId,
      nickname: getString(login?.name) || selfId,
      avatar: getString(login?.avatar) || undefined,
    },
    message,
    raw_message: rawMessage,
    infoList: {
      message_id: fallbackId,
      private_id: groupId ? '' : userId,
      group_id: groupId || undefined,
      channel_id: channelId,
      guild_id: guildId || undefined,
      target_id: selfId,
      sender: selfId,
    },
    historyKey: getString(obj.historyKey),
    _from_self_cache: true,
  }
  if (obj.revoked === true) {
    msg.revoke = true
    msg.revoked = true
    msg.revokeTime = Number(obj.revokedAt) || Date.now() / 1000
  }
  return msg
}

export async function clearAllCache(): Promise<boolean> {
  try {
    const info = await getBootstrap()
    const response = await fetch(`${location.origin}${info.basePath}/api/clear-all`, {
      method: 'POST',
    })
    return response.ok
  } catch {
    return false
  }
}

interface CacheQuery {
  platform: string
  selfId: string
  channelId: string
  limit?: number
  beforeTimeMs?: number
  cursor?: HistoryCursor
  signal?: AbortSignal
}

export async function loadChatHistoryFromCache(params: CacheQuery) {
  return (await loadChatHistoryPage(params)).messages
}

export async function loadChatHistoryPage(params: CacheQuery) {
  const info = await getBootstrap()
  const basePath = info.basePath || '/chat-patch'
  const query = new URLSearchParams({
    platform: params.platform,
    selfId: params.selfId,
    channelId: params.channelId,
    limit: String(params.limit ?? 20),
  })
  if (params.cursor) {
    query.set('beforeTime', String(params.cursor.time))
    query.set('beforeKey', params.cursor.key)
  } else if (params.beforeTimeMs) {
    query.set('beforeTime', String(params.beforeTimeMs))
  }
  const response = await fetch(`${location.origin}${basePath}/api/history?${query.toString()}`, { signal: params.signal })
  if (!response.ok) {
    throw new Error(`历史缓存 API 返回 ${response.status}`)
  }
  const result = getObject(await response.json() as unknown)
  const records = Array.isArray(result.messages) ? result.messages as unknown[] : []
  const messages: Record<string, unknown>[] = []
  for (const record of records) {
    const recordObj = getObject(record)
    const raw = getObject(recordObj.raw)
    const msg = satoriEventToOneBot(raw, params.platform)
    if (!msg || !msg.message_id) continue
    msg.self_id ||= params.selfId
    msg.channel_id ||= params.channelId
    msg.historyKey = getString(recordObj.historyKey)
    const rawTime = Number(recordObj.historyTime ?? recordObj.timestampMs ?? recordObj.timestamp ?? recordObj.receivedAt ?? 0)
    const localTime = rawTime > 1e12 ? rawTime : rawTime * 1000
    if (localTime > 0) {
      msg.local_time = localTime
      msg.timestamp_ms = localTime
      msg.time_ms = localTime
    }
    const userId = getString(msg.user_id)
    const groupId = getString(msg.group_id)
    msg.infoList = {
      message_id: getString(msg.message_id),
      private_id: groupId ? '' : userId,
      group_id: groupId || undefined,
      channel_id: getString(msg.channel_id),
      guild_id: getString(msg.guild_id),
      target_id: getString(msg.target_id),
      sender: userId,
    }
    if (recordObj.revoked === true) {
      msg.revoke = true
      msg.revoked = true
      msg.revokeTime = Number(recordObj.revokedAt) || Date.now() / 1000
    }
    messages.push(msg)
  }
  const existingIds = new Set(messages.map((item) => getString(item.message_id)))
  const selfRecords = Array.isArray(result.selfMessages) ? result.selfMessages as unknown[] : []
  for (const record of selfRecords) {
    const msg = selfMessageToOneBot(record)
    if (!msg) continue
    const messageId = getString(msg.message_id)
    const fakeId = getString(msg.fake_message_id)
    if (existingIds.has(messageId) || (fakeId && existingIds.has(fakeId))) continue
    existingIds.add(messageId)
    messages.push(msg)
  }
  messages.sort(compareHistory)
  const next = getObject(result.nextCursor)
  let cursor: HistoryCursor | null = null
  if (typeof next.key === 'string' && next.key && typeof next.time === 'number' && Number.isFinite(next.time)) {
    cursor = { key: next.key, time: next.time }
  } else if (!('nextCursor' in result) && messages.length >= (params.limit ?? 20)) {
    // 兼容只返回两组消息数组的旧版服务端。
    const time = historyTime(messages[0])
    if (time > 0) cursor = { time, key: '' }
  }
  return { messages, cursor }
}
