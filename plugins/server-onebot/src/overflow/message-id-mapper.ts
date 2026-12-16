import { logInfo } from '../index'

export const INT32_MIN_POSITIVE = 1
export const INT32_MAX = 0x7fffffff // 2147483647
export const DEFAULT_MESSAGE_ID_CACHE_SIZE = 50000

const CANONICAL_POSITIVE_INT32_RE = /^[1-9]\d{0,9}$/

export interface MessageIdMetadata {
  channelId?: string
  guildId?: string
  userId?: string
  isDirect?: boolean
  platform?: string
  selfId?: string
  timestamp?: number
  messageType?: 'group' | 'private'
  rawMessage?: string
  message?: Array<{ type: string; data: Record<string, any> }>
  sender?: {
    user_id: number
    nickname: string
    card: string
    sex: string
    age: number
    area: string
    level: string
    role: 'owner' | 'admin' | 'member'
    title: string
  }
}

export interface MessageIdEntry {
  platformId: string
  numericId: number
  meta?: MessageIdMetadata
  qqReferenceKey?: string
}

export interface MessageIdMapperOptions {
  /** Maximum entries retained in the bidirectional LRU cache (default: 50000). */
  maxSize?: number
  /** Starting synthetic ID for non-int32 platform IDs (default: 1, range 1..2147483647). */
  initialId?: number
}

/**
 * Checks whether a string represents a canonical positive signed 32-bit integer
 * (`1` .. `2147483647`) without leading zeros or surrounding whitespace.
 */
export function isCanonicalPositiveInt32String(value: string): boolean {
  if (!CANONICAL_POSITIVE_INT32_RE.test(value)) return false
  const num = Number(value)
  return Number.isSafeInteger(num) && num >= INT32_MIN_POSITIVE && num <= INT32_MAX
}

/**
 * Checks whether a number is a valid positive signed 32-bit integer (`1` .. `2147483647`).
 */
export function isPositiveInt32(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= INT32_MIN_POSITIVE &&
    value <= INT32_MAX
  )
}

/**
 * Bidirectional `platformId (string) <-> numericId (int32)` mapper with O(1) LRU eviction.
 *
 * Guarantees that every emitted numeric ID is a strictly positive signed 32-bit integer
 * (`1` .. `2147483647`), compatible with OneBot v11 and Overflow / Mirai `MessageSource.ids`.
 */
export class MessageIdMapper {
  private readonly maxSize: number
  private nextId: number
  private platformToEntry = new Map<string, MessageIdEntry>()
  private numericToEntry = new Map<number, MessageIdEntry>()
  private qqReferences = new Map<string, MessageIdEntry>()
  private ephemeralSeq = 0

  constructor(options: MessageIdMapperOptions = {}) {
    const maxSize = options.maxSize ?? DEFAULT_MESSAGE_ID_CACHE_SIZE
    this.maxSize = Number.isInteger(maxSize) && maxSize > 0 ? maxSize : DEFAULT_MESSAGE_ID_CACHE_SIZE

    const initialId = options.initialId ?? INT32_MIN_POSITIVE
    this.nextId = isPositiveInt32(initialId) ? initialId : INT32_MIN_POSITIVE
  }

  get size(): number {
    return this.platformToEntry.size
  }

  /**
   * Maps a platform message ID string to a strictly positive `int32` number (`1` .. `2147483647`).
   *
   * - Existing mappings return the same numeric ID and refresh LRU recency.
   * - Valid canonical positive int32 strings (e.g. from non-QQ adapters) reuse their numeric
   *   value directly when it does not collide with another mapped platform ID.
   * - Arbitrary strings (e.g. QQ official `ROBOT1.0_...`) or out-of-range numeric strings
   *   receive an incrementing int32 ID that wraps from `2147483647` back to `1`.
   */
  toNumeric(platformId?: string | number | null, meta?: MessageIdMetadata): number {
    const normalized =
      platformId === undefined || platformId === null || String(platformId).trim() === ''
        ? `__ephemeral_${Date.now()}_${++this.ephemeralSeq}`
        : String(platformId)

    const existing = this.platformToEntry.get(normalized)
    if (existing) {
      if (meta) {
        existing.meta = existing.meta ? { ...existing.meta, ...meta } : { ...meta }
      }
      this.touch(existing)
      return existing.numericId
    }

    let numericId: number
    if (isCanonicalPositiveInt32String(normalized)) {
      const parsed = Number(normalized)
      const occupied = this.numericToEntry.get(parsed)
      if (!occupied || occupied.platformId === normalized) {
        numericId = parsed
      } else {
        numericId = this.allocateNextId()
      }
    } else {
      numericId = this.allocateNextId()
    }

    this.evictIfNeeded()

    // Ensure target numeric slot is not pointing to a stale entry
    const previousAtSlot = this.numericToEntry.get(numericId)
    if (previousAtSlot) {
      this.forgetQQReference(previousAtSlot)
      this.platformToEntry.delete(previousAtSlot.platformId)
      this.numericToEntry.delete(numericId)
    }

    const entry: MessageIdEntry = {
      platformId: normalized,
      numericId,
      meta: meta ? { ...meta } : undefined,
    }
    this.platformToEntry.set(normalized, entry)
    this.numericToEntry.set(numericId, entry)

    logInfo('[onebot:msg-id] Mapped platformId=%s -> numericId=%d (cache=%d/%d)', normalized, numericId, this.size, this.maxSize)
    return numericId
  }

  /**
   * Looks up the original platform message ID for a mapped `int32` numeric ID.
   * Returns `undefined` when not present in the cache.
   */
  toPlatform(numericId: number | string | null | undefined): string | undefined {
    const parsed = this.parseNumericLookupKey(numericId)
    if (parsed === undefined) return undefined

    const entry = this.numericToEntry.get(parsed)
    if (!entry) return undefined

    this.touch(entry)
    logInfo('[onebot:msg-id] Restored numericId=%d -> platformId=%s', parsed, entry.platformId)
    return entry.platformId
  }

  /**
   * Resolves a client-supplied `message_id` (int32 number, numeric string, or raw platform ID)
   * back to a platform message ID string. Falls back to `String(id)` when uncached.
   */
  resolvePlatformId(id: number | string | null | undefined): string {
    if (id === undefined || id === null) return ''
    const mapped = this.toPlatform(id)
    if (mapped !== undefined) return mapped
    return String(id)
  }

  /**
   * Retrieves stored metadata for a message by either numeric `int32` ID or platform string ID.
   */
  getMetadata(id: number | string | null | undefined): MessageIdMetadata | undefined {
    const entry = this.getEntry(id)
    return entry?.meta
  }

  /**
   * Retrieves the full bidirectional entry (platformId, numericId, metadata).
   */
  getEntry(id: number | string | null | undefined): MessageIdEntry | undefined {
    if (id === undefined || id === null) return undefined

    const parsed = this.parseNumericLookupKey(id)
    if (parsed !== undefined) {
      const byNumeric = this.numericToEntry.get(parsed)
      if (byNumeric) {
        this.touch(byNumeric)
        return byNumeric
      }
    }

    const byPlatform = this.platformToEntry.get(String(id))
    if (byPlatform) {
      this.touch(byPlatform)
      return byPlatform
    }

    return undefined
  }

  /**
   * Updates or attaches metadata to an existing entry without altering its numeric ID.
   */
  updateMetadata(id: number | string, meta: Partial<MessageIdMetadata>): void {
    const entry = this.getEntry(id)
    if (!entry) return
    entry.meta = entry.meta ? { ...entry.meta, ...meta } : { ...meta }
  }

  hasPlatform(platformId: string): boolean {
    return this.platformToEntry.has(platformId)
  }

  hasNumeric(numericId: number): boolean {
    return this.numericToEntry.has(numericId)
  }

  // adapter-qq can return only REFIDX_... after its short-lived reference cache expires.
  // Keep the alias for exactly as long as the original OneBot message survives.
  rememberQQReference(numericId: number, selfId: string, channelId: string, referenceId: string): void {
    const entry = this.numericToEntry.get(numericId)
    if (!entry || !selfId || !channelId || !referenceId?.startsWith('REFIDX_')) return
    this.forgetQQReference(entry)
    entry.qqReferenceKey = JSON.stringify([selfId, channelId, referenceId])
    this.qqReferences.set(entry.qqReferenceKey, entry)
  }

  resolveQQReference(selfId: string, channelId: string, id: string): string {
    if (!id.startsWith('REFIDX_')) return id
    return this.qqReferences.get(JSON.stringify([selfId, channelId, id]))?.platformId ?? id
  }

  private forgetQQReference(entry: MessageIdEntry): void {
    const key = entry.qqReferenceKey
    if (key && this.qqReferences.get(key) === entry) this.qqReferences.delete(key)
  }

  clear(): void {
    this.qqReferences.clear()
    this.platformToEntry.clear()
    this.numericToEntry.clear()
    this.nextId = INT32_MIN_POSITIVE
  }

  private parseNumericLookupKey(id: number | string | null | undefined): number | undefined {
    if (typeof id === 'number') {
      return isPositiveInt32(id) ? id : undefined
    }
    if (typeof id === 'string') {
      const trimmed = id.trim()
      if (isCanonicalPositiveInt32String(trimmed)) {
        return Number(trimmed)
      }
    }
    return undefined
  }

  private allocateNextId(): number {
    // Bound probing so we can never infinite-loop even with tiny maxSize
    const maxAttempts = Math.min(this.maxSize + 2, INT32_MAX)
    for (let i = 0; i < maxAttempts; i++) {
      const candidate = this.nextId
      this.nextId = candidate >= INT32_MAX ? INT32_MIN_POSITIVE : candidate + 1
      if (!this.numericToEntry.has(candidate)) {
        return candidate
      }
    }

    // Cache is completely saturated with colliding entries; evict oldest and reuse its ID
    const oldest = this.evictOldest()
    if (oldest) {
      return oldest.numericId
    }
    const fallback = this.nextId
    this.nextId = fallback >= INT32_MAX ? INT32_MIN_POSITIVE : fallback + 1
    return fallback
  }

  private touch(entry: MessageIdEntry): void {
    this.platformToEntry.delete(entry.platformId)
    this.platformToEntry.set(entry.platformId, entry)
    this.numericToEntry.delete(entry.numericId)
    this.numericToEntry.set(entry.numericId, entry)
  }

  private evictIfNeeded(): void {
    while (this.platformToEntry.size >= this.maxSize) {
      if (!this.evictOldest()) break
    }
  }

  private evictOldest(): MessageIdEntry | undefined {
    const oldestKey = this.platformToEntry.keys().next().value as string | undefined
    if (oldestKey === undefined) return undefined
    const entry = this.platformToEntry.get(oldestKey)
    this.platformToEntry.delete(oldestKey)
    if (entry) {
      this.forgetQQReference(entry)
      this.numericToEntry.delete(entry.numericId)
    }
    return entry
  }
}

export const defaultMessageIdMapper = new MessageIdMapper()
