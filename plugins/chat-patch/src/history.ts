import type { KvStore, KvWriteOperation } from './database'
import type { MessageRecord, SelfMessageRecord } from './types'

function encodeKeyPart(value: string): string {
  return encodeURIComponent(value)
}

function normalizeTimestampMs(value: unknown): number {
  const num = Number(value ?? 0)
  if (!Number.isFinite(num) || num <= 0) return 0
  return num > 1e12 ? num : num * 1000
}

function messagePrefix(platform: string, selfId: string, channelId: string): string {
  return `m:${encodeKeyPart(platform)}:${encodeKeyPart(selfId)}:${encodeKeyPart(channelId)}:`
}

function messageKey(record: MessageRecord): string {
  // 统一用毫秒排序，前端 beforeTime 也传毫秒，避免按秒存储时分页取到同一批消息
  const time = String(
    normalizeTimestampMs(record.timestampMs ?? record.timestamp ?? record.receivedAt),
  ).padStart(16, '0')
  return `${messagePrefix(record.platform, record.selfId, record.channelId || '')}${time}:${encodeKeyPart(record.id || 'unknown')}`
}

// 独立命名空间保存机器人自身消息，避免和收到的用户消息混用
function selfMessagePrefix(platform: string, selfId: string, channelId: string): string {
  return `sm:${encodeKeyPart(platform)}:${encodeKeyPart(selfId)}:${encodeKeyPart(channelId)}:`
}

function selfMessageKey(record: SelfMessageRecord): string {
  const time = String(
    normalizeTimestampMs(record.timestampMs ?? record.timestamp ?? record.sentAt),
  ).padStart(16, '0')
  return `${selfMessagePrefix(record.platform, record.selfId, record.channelId)}${time}:${encodeKeyPart(record.id || 'unknown')}`
}

type RecordData = MessageRecord | SelfMessageRecord
export interface HistoryCursor {
  key: string
  time: number
}

interface Entry extends HistoryCursor {
  self: boolean
  messageId: string
  forwardId?: string
  channel: string
  bot: string
}

function describe(key: string, record: RecordData): Entry {
  const self = key.startsWith('sm:')
  const outgoing = record as SelfMessageRecord
  const incoming = record as MessageRecord
  const raw = incoming.raw as { message?: { id?: string } } | undefined
  return {
    key, self,
    time: normalizeTimestampMs(record.timestampMs ?? record.timestamp ?? outgoing.sentAt ?? incoming.receivedAt),
    messageId: String(self ? outgoing.messageId ?? '' : record.id ?? raw?.message?.id ?? ''),
    forwardId: self ? outgoing.forwardId : undefined,
    channel: messagePrefix(record.platform, record.selfId, record.channelId || ''),
    bot: JSON.stringify([record.platform, record.selfId]),
  }
}

function compare(a: HistoryCursor, b: HistoryCursor) {
  return a.time - b.time || (a.key === b.key ? 0 : a.key < b.key ? -1 : 1)
}

// 写入与翻页共用同一排序边界，同毫秒的消息按存储键区分。
function lowerBound(rows: Entry[], cursor: HistoryCursor) {
  let left = 0, right = rows.length
  while (left < right) {
    const mid = (left + right) >>> 1
    if (compare(rows[mid], cursor) < 0) left = mid + 1
    else right = mid
  }
  return left
}

// 只保留键与查找字段，消息正文仍由 LevelDB 管理。
export class History {
  private channels = new Map<string, Entry[]>()
  private byKey = new Map<string, Entry>()
  private byId = new Map<string, Set<Entry>>()
  private ready = false
  private tail = Promise.resolve()

  constructor(private db: KvStore) {}

  // 写入和裁剪共用一次 batch，失败时不提前修改索引。
  run<T>(action: () => Promise<T>) {
    const task = this.tail.then(action)
    this.tail = task.then(() => {}, () => {})
    return task
  }

  idle() { return this.tail }

  private index(entry: Entry, add: boolean) {
    if (add) this.byKey.set(entry.key, entry)
    else this.byKey.delete(entry.key)
    for (const id of [entry.messageId, entry.forwardId]) {
      if (!id) continue
      const key = JSON.stringify([entry.bot, id])
      if (add) {
        if (!this.byId.has(key)) this.byId.set(key, new Set())
        this.byId.get(key)!.add(entry)
      } else {
        const entries = this.byId.get(key)
        entries?.delete(entry)
        if (!entries?.size) this.byId.delete(key)
      }
    }
  }

  private find(platform: string, selfId: string, channelId: string, id: string, self: boolean, anyChannel = false) {
    const bot = JSON.stringify([platform, selfId])
    const channel = messagePrefix(platform, selfId, channelId)
    const entries = this.byId.get(JSON.stringify([bot, id]))
    return [...entries ?? []].filter(row => row.self === self && (anyChannel || row.channel === channel))
  }

  private reset() {
    this.channels.clear()
    this.byKey.clear()
    this.byId.clear()
  }

  async clear() {
    await this.db.clear()
    this.reset()
    await this.db.vacuum()
  }

  async prepare(limit: number) {
    if (!this.ready) {
      this.reset()
      // 从记录本身识别频道，兼容旧键且不会重复遍历相同的前缀。
      for (const prefix of ['m:', 'sm:']) {
        for await (const [key, value] of this.db.iterator({ gte: prefix, lte: prefix + '￿' })) {
          let record: RecordData
          try { record = JSON.parse(value) } catch { continue }
          if (!record?.platform || !record.selfId) continue
          const entry = describe(key, record)
          if (!this.channels.has(entry.channel)) this.channels.set(entry.channel, [])
          this.channels.get(entry.channel)!.push(entry)
          this.index(entry, true)
        }
      }
      for (const rows of this.channels.values()) rows.sort(compare)
      this.ready = true
    }
    let removed = 0
    for (const rows of this.channels.values()) {
      const count = rows.length - limit
      if (count <= 0) continue
      await this.db.batch(rows.slice(0, count).map(({ key }) => ({ type: 'del', key })))
      for (const entry of rows.splice(0, count)) this.index(entry, false)
      removed += count
    }
    return removed
  }

  async append(record: RecordData, self: boolean, limit: number) {
    const key = self ? selfMessageKey(record as SelfMessageRecord) : messageKey(record as MessageRecord)
    const entry = describe(key, record)
    const rows = this.channels.get(entry.channel) ?? []
    const removed = new Set<Entry>()
    const old = this.byKey.get(key)
    if (old) removed.add(old)
    if (self && entry.messageId) {
      for (const match of this.find(record.platform, record.selfId, record.channelId || '', entry.messageId, true)) {
        if (match.messageId === entry.messageId) removed.add(match)
      }
    }
    let excess = rows.length - removed.size + 1 - limit
    for (let i = 0; excess > 0; i++) {
      if (removed.has(rows[i])) continue
      if (!rows[i] || compare(entry, rows[i]) < 0) return
      removed.add(rows[i])
      excess--
    }
    const ops: KvWriteOperation[] = [...removed].map(row => ({ type: 'del', key: row.key }))
    ops.push({ type: 'put', key, value: JSON.stringify(record) })
    await this.db.batch(ops)
    for (const row of removed) {
      rows.splice(rows.indexOf(row), 1)
      this.index(row, false)
    }
    rows.splice(lowerBound(rows, entry), 0, entry)
    this.channels.set(entry.channel, rows)
    this.index(entry, true)
  }

  async page(platform: string, selfId: string, channelId: string, cursor: HistoryCursor, limit: number, self?: boolean) {
    const rows = this.channels.get(messagePrefix(platform, selfId, channelId)) ?? []
    const selected: Entry[] = []
    let index = lowerBound(rows, cursor)
    // 一次读取收发两类消息，额外探测一条索引判断是否还有下一页。
    while (index > 0 && selected.length <= limit) {
      const row = rows[--index]
      if (self === undefined || row.self === self) selected.push(row)
    }
    const hasMore = selected.length > limit
    if (hasMore) selected.pop()
    const oldest = selected[selected.length - 1]
    const nextCursor = hasMore && oldest ? { time: oldest.time, key: oldest.key } : null
    const entries = await Promise.all(selected.map(async ({ key, time, self }) => ({
      key, time, self, value: await this.db.get(key),
    })))
    return { entries, nextCursor }
  }

  async list(platform: string, selfId: string, channelId: string, before: number, limit: number, self: boolean) {
    const page = await this.page(platform, selfId, channelId, { time: before, key: '' }, limit, self)
    return page.entries.map(row => row.value)
  }

  async patch(platform: string, selfId: string, channelId: string, id: string, self: boolean, patch: Partial<SelfMessageRecord>) {
    const rows = this.find(platform, selfId, channelId, id, self).filter(row => row.messageId === id)
    const ops: KvWriteOperation[] = []
    const updates: Entry[] = []
    for (const row of rows) {
      const data = JSON.parse(await this.db.get(row.key))
      const next = { ...data, ...patch, id: data.id, sentAt: data.sentAt }
      ops.push({ type: 'put', key: row.key, value: JSON.stringify(next) })
      updates.push(describe(row.key, next))
    }
    if (!ops.length) return false
    await this.db.batch(ops)
    rows.forEach((row, i) => {
      this.index(row, false)
      row.messageId = updates[i].messageId
      row.forwardId = updates[i].forwardId
      this.index(row, true)
    })
    return true
  }

  async forward(platform: string, selfId: string, channelId: string, id: string) {
    for (const row of this.find(platform, selfId, channelId, id, true, !channelId)) {
      const record: SelfMessageRecord = JSON.parse(await this.db.get(row.key))
      if (Array.isArray(record.forwardContent) && record.forwardContent.length) return record.forwardContent
    }
    return null
  }

  async clearChannel(platform: string, selfId: string, channelId: string) {
    const channel = messagePrefix(platform, selfId, channelId)
    const rows = this.channels.get(channel)
    if (!rows?.length) return
    await this.db.batch(rows.map(({ key }) => ({ type: 'del', key })))
    for (const row of rows) this.index(row, false)
    this.channels.delete(channel)
  }
}
