import { createHash } from 'node:crypto'
import type { Context } from 'koishi'
import { BotScope, legacyTarget, registerLegacyTables, sameBot } from '../bot-finder'

export interface Route extends BotScope {
  channelId?: string
  guildId?: string
  userId?: string
  isDirect?: boolean
}

type Kind = 'user' | 'channel'

export interface Identity extends BotScope {
  key: string
  numeric: string
  kind: Kind
  rawId: string
  channelId: string
  guildId: string
}

declare module 'koishi' {
  interface Tables {
    onebot_identity: Identity
  }
}

// Keep the new range above both legacy unsigned IDs and configured 5–14 digit logins.
// Decimal strings avoid driver-specific integer widths. Only JSON uses numbers.
export const ID_BASE = 100_000_000_000_000

export function registerIdentityTables(ctx: Context) {
  registerLegacyTables(ctx)
  ctx.model.extend('onebot_identity', {
    key: 'string(64)',
    numeric: 'string(16)',
    kind: 'string(8)',
    platform: 'text',
    selfId: 'text',
    rawId: 'text',
    channelId: 'text',
    guildId: 'text',
  }, { primary: 'key', unique: ['numeric'] })
}

export function conversationKey(route: Partial<Route>, messageId?: string) {
  const { platform, selfId, isDirect, userId, channelId, guildId } = route
  const channel = channelId || (isDirect ? '' : guildId)
  const parent = isDirect ? userId : guildId || channel
  return JSON.stringify([platform, selfId, !!isDirect, parent, channel, messageId])
}

export function userKey(scope: BotScope, id: string) {
  return JSON.stringify([scope.platform, scope.selfId, id])
}

function getScope(ctx: Context, scope?: Route): Route {
  if (scope?.platform && scope.selfId) return scope
  const bots = ctx.bots.filter(bot => !scope?.platform || bot.platform === scope.platform)
  if (bots.length !== 1) throw new Error('A unique adapter account is required')
  return { ...scope, platform: bots[0].platform, selfId: bots[0].selfId }
}

// Coalesce identical first writes locally. The database also protects independent processes.
const pending = new WeakMap<Context, Map<string, Promise<number>>>()

async function encode(kind: Kind, rawId: string, ctx: Context, route?: Route): Promise<number> {
  if (rawId == null || rawId === '') return 0
  rawId = String(rawId)
  const { platform, selfId, guildId, channelId, userId, isDirect } = getScope(ctx, route)
  const direct = kind === 'user' && isDirect && userId === rawId
  const channel = kind === 'channel' ? rawId : direct ? channelId || '' : ''
  const guild = kind === 'channel' || direct ? guildId || '' : ''
  const tuple = [kind, platform, selfId, kind === 'channel' ? guild || rawId : '', rawId]
  const key = createHash('sha256').update(JSON.stringify(tuple)).digest('hex')
  let operations = pending.get(ctx)
  if (!operations) {
    operations = new Map()
    pending.set(ctx, operations)
  }
  const operationKey = JSON.stringify([key, channel, guild])
  const current = operations.get(operationKey)
  if (current) return current
  const work = persist(ctx, { key, kind, platform, selfId, rawId, channelId: channel, guildId: guild })
  operations.set(operationKey, work)
  try {
    return await work
  } finally {
    operations.delete(operationKey)
  }
}

async function persist(ctx: Context, identity: Omit<Identity, 'numeric'>) {
  const { key, kind, rawId, channelId, guildId } = identity
  const db = ctx.database
  let [row] = await db.get('onebot_identity', { key })

  // The two unique indexes arbitrate concurrent inserts, including across processes.
  for (let attempt = 0; !row && attempt < 16; attempt++) {
    const digest = attempt ? createHash('sha256').update(key + ':' + attempt).digest('hex') : key
    const numeric = String(ID_BASE + Number.parseInt(digest.slice(0, 12), 16))
    try {
      await db.create('onebot_identity', { ...identity, numeric })
      return Number(numeric)
    } catch (error) {
      row = (await db.get('onebot_identity', { key }))[0]
      if (!row && !(await db.get('onebot_identity', { numeric })).length) throw error
    }
  }
  if (!row || row.kind !== kind || row.rawId !== rawId || !sameBot(row, identity)
    || (kind === 'channel' && (row.guildId || rawId) !== (guildId || rawId))) {
    throw new Error('OneBot identity collision')
  }
  // Group activity and mentions must never erase the last known direct channel.
  if (kind === 'user' && channelId && (row.channelId !== channelId || row.guildId !== guildId)) {
    await db.set('onebot_identity', { key }, { channelId, guildId })
  }
  return Number(row.numeric)
}

export function encodeStringId(id: string, ctx: Context, route?: Route) {
  return encode('user', id, ctx, route)
}

export function encodeChannelId(id: string, ctx: Context, route?: Route) {
  return encode('channel', id, ctx, route)
}

export async function resolveIdentity(ctx: Context, kind: Kind, id: number | string, scope?: BotScope): Promise<Identity> {
  if (!/^[1-9]\d*$/.test(String(id)) || !Number.isSafeInteger(Number(id))) {
    throw new Error('Invalid OneBot ' + kind + ' ID')
  }
  const numeric = String(id)
  let row: Identity
  if (Number(id) < ID_BASE) {
    row = { ...await legacyTarget(ctx, kind, Number(id)), numeric, kind, key: '' }
  } else {
    row = (await ctx.database.get('onebot_identity', { numeric }))[0]
  }
  if (!row || row.kind !== kind) throw new Error('Unknown OneBot ' + kind + ' ID')
  if (scope && !sameBot(row, scope)) throw new Error('ID belongs to a different adapter account')
  return row
}

export async function decodeStringId(id: number | string, ctx: Context, scope?: BotScope) {
  return (await resolveIdentity(ctx, 'user', id, scope)).rawId
}

export async function decodeChannelId(id: number | string, ctx: Context) {
  return (await resolveIdentity(ctx, 'channel', id)).rawId
}

const PURE_NON_NEGATIVE_INT_RE = /^\d+$/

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
