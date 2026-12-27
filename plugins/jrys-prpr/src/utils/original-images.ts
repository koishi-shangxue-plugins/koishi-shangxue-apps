import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Context, Logger, Session } from 'koishi'

interface OriginalImageRecord {
  scope?: string
  messageId: string[]
  messageTime: string
  backgroundURL: string
}

interface SharedIndex {
  users: number
  tail: Promise<void>
  cache?: { stamp: string, images: OriginalImageRecord[] }
}

const indices = new Map<string, SharedIndex>()

function scopeOf(session: Session) {
  return JSON.stringify([session.platform, session.selfId, session.guildId, session.channelId || session.userId])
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
      const obj = value as Record<string, unknown>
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

function normalizeOriginalImageRecord(input: unknown): OriginalImageRecord | null {
  if (!input || typeof input !== 'object') return null
  const record = input as Record<string, unknown>
  if (record.scope !== undefined && typeof record.scope !== 'string') return null
  const scope = typeof record.scope === 'string' ? record.scope : undefined
  const messageTime = typeof record.messageTime === 'string' ? record.messageTime : ''
  const backgroundURL = typeof record.backgroundURL === 'string' ? record.backgroundURL : ''
  const messageId = normalizeMessageIds(record.messageId)
  if (!messageTime || !backgroundURL) return null
  return { scope, messageId, messageTime, backgroundURL }
}

async function stampOf(file: string) {
  const info = await stat(file, { bigint: true })
  return [info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
}

async function readImages(file: string, index: SharedIndex): Promise<OriginalImageRecord[]> {
  try {
    const stamp = await stampOf(file)
    if (index.cache?.stamp === stamp) return index.cache.images
    const data: unknown = JSON.parse(await readFile(file, 'utf8'))
    if (!Array.isArray(data)) throw new Error('原图缓存格式无效')
    const images = data.map(normalizeOriginalImageRecord).filter((item): item is OriginalImageRecord => !!item)
    index.cache = { stamp, images }
    return images
  } catch (error) {
    index.cache = undefined
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    // 格式异常时保留原文件，避免误覆盖。
    throw error
  }
}

export function createOriginalImages(ctx: Context, logger: Logger) {
  const file = path.resolve(ctx.baseDir, 'data', 'jrys-prpr', 'OriginalImageURL_data.json')
  const key = process.platform === 'win32' ? file.toLowerCase() : file
  const index: SharedIndex = indices.get(key) ?? { users: 0, tail: Promise.resolve() }
  index.users++
  indices.set(key, index)
  let stopped = false

  // 同一文件的读取、去重和替换串行执行，卸载时等待已接收的写入。
  function run<T>(action: () => Promise<T>) {
    const task = index.tail.then(action)
    index.tail = task.then(() => {}, () => {})
    return task
  }

  ctx.on('dispose', async () => {
    stopped = true
    await index.tail
    if (--index.users === 0) indices.delete(key)
  })

  async function record(session: Session, ids: unknown, messageTime: string, backgroundURL: string) {
    if (stopped || ids == null || !messageTime || !backgroundURL) return
    const scope = scopeOf(session)
    const messageId = normalizeMessageIds(ids)
    try {
      await run(async () => {
        const images = await readImages(file, index)
        // 同一秒生成的时间码可能相同，有消息 ID 时按 ID 去重。
        const next = images.filter(image => image.scope !== scope || (messageId.length
          ? !image.messageId.some(id => messageId.includes(id))
          : image.messageId.length > 0 || image.messageTime !== messageTime))
        next.unshift({ scope, messageId, messageTime, backgroundURL })
        const limited = next.slice(0, 100)
        const temp = file + '.' + randomUUID() + '.tmp'
        await mkdir(path.dirname(file), { recursive: true })
        try {
          await writeFile(temp, JSON.stringify(limited, null, 2), { encoding: 'utf8', flag: 'wx' })
          await rename(temp, file)
          index.cache = { stamp: await stampOf(file), images: limited }
        } finally {
          await rm(temp, { force: true })
        }
      })
    } catch (error) {
      // 图片已发出，索引写入失败不能触发重新发送。
      logger.error('写入原图缓存失败', error)
    }
  }

  async function find(session: Session, input: string) {
    if (stopped) return
    const scope = scopeOf(session)
    const id = String(input).trim()
    if (!id) return
    const images = await run(() => readImages(file, index))
    if (stopped) return
    // 数字消息 ID 可能比时间码更长，始终优先匹配消息 ID。
    const current = images.filter(image => image.scope === scope)
    const legacy = images.filter(image => image.scope === undefined)
    return current.find(image => image.messageId.includes(id))?.backgroundURL
      ?? legacy.find(image => image.messageId.includes(id))?.backgroundURL
      ?? current.find(image => image.messageTime === id)?.backgroundURL
      ?? legacy.find(image => image.messageTime === id)?.backgroundURL
  }

  return { record, find }
}

export type OriginalImages = ReturnType<typeof createOriginalImages>
