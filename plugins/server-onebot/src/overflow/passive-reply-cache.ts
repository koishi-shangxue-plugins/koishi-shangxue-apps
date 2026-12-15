import { logInfo } from '../index'

export const DEFAULT_PASSIVE_REPLY_TTL_SECONDS = 290
export const DEFAULT_PASSIVE_REPLY_TTL_MS = DEFAULT_PASSIVE_REPLY_TTL_SECONDS * 1000
export const DEFAULT_MAX_PASSIVE_CONVERSATIONS = 5000
export const DEFAULT_MAX_PASSIVE_MESSAGES = 10000
export const DEFAULT_MAX_RECENT_SESSIONS = 1000

export const QQ_OFFICIAL_PLATFORMS = new Set(['qq', 'qqguild'])

export function isQQOfficialPlatform(platform?: string): boolean {
  return typeof platform === 'string' && QQ_OFFICIAL_PLATFORMS.has(platform)
}

export interface PassiveReplyEntry {
  session: any
  messageId: string
  channelId: string
  guildId?: string
  userId?: string
  isDirect: boolean
  platform: string
  selfId: string
  receivedAt: number
  isAtSelf: boolean
}

export interface PassiveReplyCacheOptions {
  /** Cache entry TTL in milliseconds (default: 290_000 ms = 4m50s, under QQ's 5m window). */
  ttlMs?: number
  /** Maximum conversation slots per group/private map (default: 5000). */
  maxConversations?: number
  /** Maximum messageId -> session slots (default: 10000). */
  maxMessages?: number
  /** Maximum recent sessions kept for history queries (default: 1000). */
  maxRecentSessions?: number
}

export interface CachedGroupMeta {
  channelId: string
  name: string
  updatedAt: number
}

export interface CachedMemberMeta {
  channelId: string
  userId: string
  nickname: string
  card: string
  role: 'owner' | 'admin' | 'member'
  lastSentTime: number
}

export interface CachedUserMeta {
  userId: string
  nickname: string
  updatedAt: number
}

function stripPrivatePrefix(id: string): string {
  return id.startsWith('private:') ? id.slice('private:'.length) : id
}

/**
 * Caches recent inbound Koishi sessions so QQ official adapters (`qq` / `qqguild`)
 * can automatically inject passive reply context (`options.session` -> `msg_id` & auto-incrementing `msg_seq`)
 * when OneBot clients send replies without an explicit `reply` segment.
 */
export class PassiveReplyCache {
  private ttlMs: number
  private readonly maxConversations: number
  private readonly maxMessages: number
  private readonly maxRecentSessions: number

  private groupLatest = new Map<string, PassiveReplyEntry>()
  private privateLatest = new Map<string, PassiveReplyEntry>()
  private byMessageId = new Map<string, PassiveReplyEntry>()
  private recentSessions: PassiveReplyEntry[] = []

  constructor(options: PassiveReplyCacheOptions = {}) {
    this.ttlMs =
      typeof options.ttlMs === 'number' && Number.isFinite(options.ttlMs) && options.ttlMs > 0
        ? options.ttlMs
        : DEFAULT_PASSIVE_REPLY_TTL_MS
    this.maxConversations = options.maxConversations ?? DEFAULT_MAX_PASSIVE_CONVERSATIONS
    this.maxMessages = options.maxMessages ?? DEFAULT_MAX_PASSIVE_MESSAGES
    this.maxRecentSessions = options.maxRecentSessions ?? DEFAULT_MAX_RECENT_SESSIONS
  }

  get ttl(): number {
    return this.ttlMs
  }

  setTtlMs(ttlMs: number): void {
    if (typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs > 0) {
      this.ttlMs = ttlMs
    }
  }

  get groupSize(): number {
    return this.groupLatest.size
  }

  get privateSize(): number {
    return this.privateLatest.size
  }

  get messageIndexSize(): number {
    return this.byMessageId.size
  }

  /**
   * Records an inbound message session for passive reply injection and recent history lookup.
   * Non-message sessions without a message/event identifier are ignored.
   */
  record(session: any, now: number = Date.now()): PassiveReplyEntry | null {
    if (!session) return null

    const isMessageEvent =
      session.type === 'message' ||
      session.type === 'message-created' ||
      session.type === undefined
    const messageId = session.messageId ? String(session.messageId) : ''
    const hasEventToken = Boolean(messageId || session.qq?.id)

    if (!isMessageEvent && !hasEventToken) {
      return null
    }

    const isDirect = Boolean(session.isDirect)
    const rawUserId = session.userId ? String(session.userId) : undefined
    const rawGuildId = session.guildId ? String(session.guildId) : undefined
    const rawChannelId = session.channelId
      ? String(session.channelId)
      : isDirect
        ? (rawUserId ? `private:${rawUserId}` : '')
        : (rawGuildId || '')

    if (!rawChannelId && !rawUserId) {
      return null
    }

    const entry: PassiveReplyEntry = {
      session,
      messageId,
      channelId: rawChannelId,
      guildId: rawGuildId,
      userId: rawUserId,
      isDirect,
      platform: String(session.platform || ''),
      selfId: String(session.selfId || ''),
      receivedAt: now,
      isAtSelf: Boolean(session.stripped?.atSelf),
    }

    if (isDirect) {
      if (rawUserId) {
        this.setBounded(this.privateLatest, stripPrivatePrefix(rawUserId), entry, this.maxConversations)
      }
      if (rawChannelId) {
        const cleanChannel = stripPrivatePrefix(rawChannelId)
        if (cleanChannel && cleanChannel !== rawUserId) {
          this.setBounded(this.privateLatest, cleanChannel, entry, this.maxConversations)
        }
      }
    } else {
      if (rawChannelId) {
        this.setBounded(this.groupLatest, rawChannelId, entry, this.maxConversations)
      }
      if (rawGuildId && rawGuildId !== rawChannelId) {
        this.setBounded(this.groupLatest, rawGuildId, entry, this.maxConversations)
      }
    }

    if (messageId) {
      this.setBounded(this.byMessageId, messageId, entry, this.maxMessages)
    }

    this.recentSessions.push(entry)
    if (this.recentSessions.length > this.maxRecentSessions) {
      this.recentSessions.splice(0, this.recentSessions.length - this.maxRecentSessions)
    }

    this.pruneExpiredRecent(now)

    logInfo(
      '[onebot:passive-reply] Cached %s session (platform=%s, channelId=%s, userId=%s, msgId=%s, ttl=%dms)',
      isDirect ? 'private' : 'group',
      entry.platform,
      entry.channelId,
      entry.userId || '',
      entry.messageId || 'none',
      this.ttlMs,
    )

    return entry
  }

  /**
   * Returns the latest unexpired passive reply entry for a group/guild channel, or `undefined`.
   */
  getLatestGroup(channelId: string, now: number = Date.now()): PassiveReplyEntry | undefined {
    if (!channelId) return undefined
    const entry = this.groupLatest.get(channelId)
    if (!entry) return undefined
    if (this.isExpired(entry, now)) {
      this.groupLatest.delete(channelId)
      return undefined
    }
    return entry
  }

  /**
   * Returns the latest unexpired passive reply entry for a private chat user, or `undefined`.
   */
  getLatestPrivate(userId: string, now: number = Date.now()): PassiveReplyEntry | undefined {
    if (!userId) return undefined
    const key = stripPrivatePrefix(String(userId))
    const entry = this.privateLatest.get(key)
    if (!entry) return undefined
    if (this.isExpired(entry, now)) {
      this.privateLatest.delete(key)
      return undefined
    }
    return entry
  }

  /**
   * Returns the unexpired passive reply entry matching a specific platform `messageId`.
   */
  getByMessageId(messageId: string, now: number = Date.now()): PassiveReplyEntry | undefined {
    if (!messageId) return undefined
    const entry = this.byMessageId.get(messageId)
    if (!entry) return undefined
    if (this.isExpired(entry, now)) {
      this.byMessageId.delete(messageId)
      return undefined
    }
    return entry
  }

  /**
   * Resolves the latest unexpired entry for either a private user or group channel.
   */
  getLatest(targetChannelId: string, targetUserId: string | null, isPrivate: boolean, now: number = Date.now()): PassiveReplyEntry | undefined {
    if (isPrivate) {
      if (targetUserId) {
        const byUser = this.getLatestPrivate(targetUserId, now)
        if (byUser) return byUser
      }
      if (targetChannelId) {
        return this.getLatestPrivate(targetChannelId, now)
      }
      return undefined
    }
    return this.getLatestGroup(targetChannelId, now)
  }

  /**
   * Returns all unexpired recent sessions (used for history queries and backward compatibility).
   */
  getRecentSessions(now: number = Date.now()): PassiveReplyEntry[] {
    this.pruneExpiredRecent(now)
    return this.recentSessions.slice()
  }

  /**
   * Removes all expired entries across all internal indexes.
   */
  cleanup(now: number = Date.now()): number {
    let removed = 0
    for (const [key, entry] of this.groupLatest.entries()) {
      if (this.isExpired(entry, now)) {
        this.groupLatest.delete(key)
        removed++
      }
    }
    for (const [key, entry] of this.privateLatest.entries()) {
      if (this.isExpired(entry, now)) {
        this.privateLatest.delete(key)
        removed++
      }
    }
    for (const [key, entry] of this.byMessageId.entries()) {
      if (this.isExpired(entry, now)) {
        this.byMessageId.delete(key)
        removed++
      }
    }
    const beforeRecent = this.recentSessions.length
    this.pruneExpiredRecent(now)
    removed += beforeRecent - this.recentSessions.length
    return removed
  }

  clear(): void {
    this.groupLatest.clear()
    this.privateLatest.clear()
    this.byMessageId.clear()
    this.recentSessions = []
  }

  isExpired(entry: PassiveReplyEntry, now: number = Date.now()): boolean {
    return now - entry.receivedAt >= this.ttlMs
  }

  private pruneExpiredRecent(now: number): void {
    if (this.recentSessions.length === 0) return
    let firstValid = 0
    while (firstValid < this.recentSessions.length && this.isExpired(this.recentSessions[firstValid], now)) {
      firstValid++
    }
    if (firstValid > 0) {
      this.recentSessions.splice(0, firstValid)
    }
  }

  private setBounded<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
    if (map.has(key)) {
      map.delete(key)
    } else if (map.size >= limit) {
      const oldestKey = map.keys().next().value as K | undefined
      if (oldestKey !== undefined) {
        map.delete(oldestKey)
      }
    }
    map.set(key, value)
  }
}

/**
 * Lightweight bounded in-memory cache of groups, group members, and users seen in inbound sessions.
 * Used as graceful fallback when official QQ adapters do not implement or restrict list/info APIs.
 */
export class EntityCache {
  private readonly maxEntries: number
  private groups = new Map<string, CachedGroupMeta>()
  private groupMembers = new Map<string, Map<string, CachedMemberMeta>>()
  private users = new Map<string, CachedUserMeta>()

  constructor(maxEntries = 5000) {
    this.maxEntries = maxEntries
  }

  recordSession(session: any): void {
    if (!session) return
    const now = Math.floor((typeof session.timestamp === 'number' && Number.isFinite(session.timestamp) ? session.timestamp : Date.now()) / 1000)
    const userId = session.userId ? String(session.userId) : ''
    const nickname = String(session.author?.name || session.author?.nick || session.username || '')
    const card = String(session.author?.nick || '')
    const role = extractMemberRole(session.author?.roles)

    if (userId) {
      this.setBounded(this.users, userId, {
        userId,
        nickname: nickname || card || userId,
        updatedAt: now,
      }, this.maxEntries)
    }

    const isGroup = !session.isDirect && Boolean(session.guildId || session.channelId)
    if (isGroup) {
      const groupId = String(session.guildId || session.channelId)
      const groupName = String(session.event?.guild?.name || session.event?.channel?.name || '')
      const existingGroup = this.groups.get(groupId)
      this.setBounded(this.groups, groupId, {
        channelId: groupId,
        name: groupName || existingGroup?.name || '',
        updatedAt: now,
      }, this.maxEntries)

      if (userId) {
        let members = this.groupMembers.get(groupId)
        if (!members) {
          if (this.groupMembers.size >= this.maxEntries) {
            const oldestGroup = this.groupMembers.keys().next().value as string | undefined
            if (oldestGroup !== undefined) this.groupMembers.delete(oldestGroup)
          }
          members = new Map()
          this.groupMembers.set(groupId, members)
        }
        this.setBounded(members, userId, {
          channelId: groupId,
          userId,
          nickname: nickname || card || userId,
          card,
          role,
          lastSentTime: now,
        }, 2000)
      }
    }
  }

  getGroup(channelId: string): CachedGroupMeta | undefined {
    return this.groups.get(channelId)
  }

  getAllGroups(): CachedGroupMeta[] {
    return Array.from(this.groups.values())
  }

  getMember(channelId: string, userId: string): CachedMemberMeta | undefined {
    return this.groupMembers.get(channelId)?.get(userId)
  }

  getGroupMembers(channelId: string): CachedMemberMeta[] {
    const members = this.groupMembers.get(channelId)
    return members ? Array.from(members.values()) : []
  }

  getUser(userId: string): CachedUserMeta | undefined {
    return this.users.get(userId)
  }

  getAllUsers(): CachedUserMeta[] {
    return Array.from(this.users.values())
  }

  clear(): void {
    this.groups.clear()
    this.groupMembers.clear()
    this.users.clear()
  }

  private setBounded<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
    if (map.has(key)) {
      map.delete(key)
    } else if (map.size >= limit) {
      const oldestKey = map.keys().next().value as K | undefined
      if (oldestKey !== undefined) map.delete(oldestKey)
    }
    map.set(key, value)
  }
}

export function extractMemberRole(roles?: any[]): 'owner' | 'admin' | 'member' {
  if (!Array.isArray(roles)) return 'member'
  let isAdmin = false
  for (const role of roles) {
    const raw = typeof role === 'string'
      ? role
      : (role && typeof role === 'object' ? String(role.id ?? role.name ?? '') : String(role ?? ''))
    const lower = raw.toLowerCase()
    if (lower === 'owner' || lower === '4') return 'owner'
    if (lower === 'admin' || lower === 'administrator' || lower === '2') isAdmin = true
  }
  return isAdmin ? 'admin' : 'member'
}

export const defaultPassiveReplyCache = new PassiveReplyCache()
export const defaultEntityCache = new EntityCache()
