import type { Session } from 'koishi'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { GlobalSubscriptionData, SubscriptionInfo } from './index'

export type Destination = Pick<Session, 'selfId' | 'channelId' | 'platform'>

// 使用三个独立字段匹配，旧版 id 未包含平台。
export function matches(sub: SubscriptionInfo, target: Destination) {
  return sub.platform === target.platform && sub.selfId === target.selfId && sub.channelId === target.channelId
}

function key(target: Destination) {
  return JSON.stringify([target.platform, target.selfId, target.channelId])
}

export class Subscriptions {
  private index = new Map<string, SubscriptionInfo>()
  private writes = Promise.resolve()
  private disposed = false
  private current: GlobalSubscriptionData = { subscribed: [], UPNames: {} }

  constructor(private file: string) {}

  get data() { return this.current }

  private publish(data: GlobalSubscriptionData) {
    this.current = data
    this.index = new Map(data.subscribed.map(sub => [key(sub), sub]))
  }

  async load() {
    await mkdir(path.dirname(this.file), { recursive: true })
    try {
      const parsed: GlobalSubscriptionData = JSON.parse(await readFile(this.file, 'utf8'))
      if (!Array.isArray(parsed?.subscribed) || !parsed.subscribed.every(item =>
        Array.isArray(item?.subscribedUids) && Array.isArray(item.pushTypes))) {
        throw new Error('订阅文件格式错误')
      }
      // 老版本退订后遗留的空频道不应接收全部动态。
      this.publish({
        subscribed: parsed.subscribed.filter(item => item.subscribedUids.length),
        UPNames: parsed.UPNames ?? {},
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  find(target: Destination) {
    return this.index.get(key(target))
  }

  // 每次编辑基于上一笔成功提交的快照，写入失败不改变内存中的订阅。
  update(edit: (next: GlobalSubscriptionData) => boolean) {
    if (this.disposed) return Promise.reject(new Error('订阅服务已停止'))
    const task = this.writes.then(async () => {
      const next = structuredClone(this.current)
      if (!edit(next)) return false
      const temp = this.file + '.' + randomUUID() + '.tmp'
      try {
        await writeFile(temp, JSON.stringify(next, null, 2), 'utf8')
        await rename(temp, this.file)
        this.publish(next)
        return true
      } finally {
        await unlink(temp).catch(() => {})
      }
    })
    this.writes = task.then(() => {}, () => {})
    return task
  }

  dispose() {
    this.disposed = true
    return this.writes
  }
}
