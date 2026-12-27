import fs from 'node:fs'
import type { Context } from 'koishi'
import { formatLocalDate } from './jrys'
import type { Config } from '../types'

export interface OriginalImageRecord {
  messageId: string[]
  messageTime: string
  backgroundURL: string
}

function normalizeMessageIds(messageId: unknown): string[] {
  const result: string[] = []

  const push = (value: unknown) => {
    if (value == null) return
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed) result.push(trimmed)
      return
    }
    if (typeof value === 'number' || typeof value === 'bigint') {
      result.push(String(value))
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) push(item)
      return
    }
    if (typeof value === 'object') {
      const obj = value as Record<string, any>
      const candidates = [
        obj.messageId,
        obj.message_id,
        obj.messageIDs,
        obj.message_ids,
        obj.ids,
        obj.id,
        obj.data,
      ]
      for (const candidate of candidates) {
        push(candidate)
      }
      return
    }
  }

  push(messageId)
  return Array.from(new Set(result))
}

function normalizeOriginalImageRecord(record: any): OriginalImageRecord | null {
  if (!record || typeof record !== 'object') return null
  const messageTime = typeof record.messageTime === 'string' ? record.messageTime : ''
  const backgroundURL = typeof record.backgroundURL === 'string' ? record.backgroundURL : ''
  const messageId = normalizeMessageIds(record.messageId)
  if (!messageTime || !backgroundURL) return null
  return { messageId, messageTime, backgroundURL }
}

function readOriginalImageRecords(jsonFilePath: string): OriginalImageRecord[] {
  try {
    if (!fs.existsSync(jsonFilePath)) return []
    const raw = fs.readFileSync(jsonFilePath, 'utf-8')
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.map(normalizeOriginalImageRecord).filter(Boolean) as OriginalImageRecord[]
  } catch {
    return []
  }
}

function writeOriginalImageRecords(jsonFilePath: string, records: OriginalImageRecord[]): void {
  fs.writeFileSync(jsonFilePath, JSON.stringify(records, null, 2), 'utf-8')
}

// 同一用户的两种输出模式共用结算队列，跨群限制也在锁内判断。
export function createSignIn(ctx: Context, config: Config, stopped: () => boolean = () => false) {
  const pending = new Map<string, Promise<boolean>>()
  return async (userid: string, channelId: string, uid: number, now: Date) => {
    const day = formatLocalDate(now)
    const key = { userid, channelId }
    const previous = pending.get(userid)
    const task = (async () => {
      if (previous) await previous.catch(() => false)
      if (stopped()) return true
      if (!ctx.database && !config.enablecurrency) return false
      const records = await ctx.database.get('jrysprprdata', config.Repeated_signin_for_different_groups ? key : { userid })
      if (stopped()) return true
      if (records.some(row => row.lastSignIn >= day)) return true
      const current = records.find(row => row.channelId === channelId)
      const previousDay = current?.lastSignIn
      if (current) await ctx.database.set('jrysprprdata', key, { lastSignIn: day })
      else await ctx.database.create('jrysprprdata', { ...key, lastSignIn: day })
      try {
        const amount = config.maintenanceCostPerUnit
        if (config.enablecurrency && amount) {
          if (!Number.isSafeInteger(uid) || uid <= 0) throw new Error('未绑定内部用户')
          if (amount > 0) await ctx.monetary.gain(uid, amount, config.currency)
          else await ctx.monetary.cost(uid, -amount, config.currency)
        }
      } catch (error) {
        const reserved = { ...key, lastSignIn: day }
        if (current) await ctx.database.set('jrysprprdata', reserved, { lastSignIn: previousDay })
        else await ctx.database.remove('jrysprprdata', reserved)
        throw error
      }
      return false
    })()
    pending.set(userid, task)
    try {
      return await task
    } finally {
      if (pending.get(userid) === task) pending.delete(userid)
    }
  }
}

export async function getUserCurrency(ctx: Context, uid: string, currency: string): Promise<number> {
  try {
    const numericUserId = Number(uid)
    const [data] = await ctx.database.get('monetary', { uid: numericUserId, currency }, ['value'])
    return data ? data.value : 0
  } catch (error) {
    ctx.logger.error(`failed to get currency for ${uid}: ${error}`)
    return 0
  }
}

export async function recordOriginalImage(
  ctx: Context,
  jsonFilePath: string,
  record: Partial<OriginalImageRecord>,
  logInfo: (...args: any[]) => void
): Promise<void> {
  try {
    const nextRecord = normalizeOriginalImageRecord(record)
    if (!nextRecord) return
    if (nextRecord.messageId.length === 0) {
      ctx.logger.warn(`skip original image cache record without messageId: ${JSON.stringify(record)}`)
      return
    }

    const current = readOriginalImageRecords(jsonFilePath)
    const filtered = current.filter(item => {
      if (item.messageTime === nextRecord.messageTime) return false
      return !item.messageId.some(id => nextRecord.messageId.includes(id))
    })

    filtered.unshift(nextRecord)
    writeOriginalImageRecords(jsonFilePath, filtered.slice(0, 100))
    logInfo(`recorded original image cache: ${nextRecord.messageTime}`)
  } catch (error) {
    ctx.logger.error(`failed to write original image cache: ${error}`)
  }
}

export async function getOriginalImageURL(ctx: Context, jsonFilePath: string, messageIdOrTime: string): Promise<string | null> {
  try {
    const images = readOriginalImageRecords(jsonFilePath)
    const input = String(messageIdOrTime)
    const isTimestamp = /^\d{15,}$/.test(input)

    for (const image of images) {
      if (isTimestamp) {
        if (image.messageTime === input) return image.backgroundURL
      } else if (image.messageId.includes(input)) {
        return image.backgroundURL
      } else if (image.messageId.length === 0 && image.messageTime === input) {
        return image.backgroundURL
      }
    }

    return null
  } catch (error) {
    ctx.logger.error(`failed to read original image cache: ${error}`)
    throw error
  }
}
