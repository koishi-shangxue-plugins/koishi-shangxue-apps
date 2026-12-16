import { loggerError } from '../index'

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

export function resetFallbackIdMaps(): void {
  fallbackUserIdMap.clear()
  fallbackChannelIdMap.clear()
}
