import { type Context, Universal } from 'koishi'
import type { Config, SubscriptionInfo } from './index'
import type { Destination, Subscriptions } from './subscriptions'

interface Push {
  uid: string
  message: string
  eventId: string
  cover?: string
  type?: string
}

interface Delivery {
  online(target: Destination): boolean
  send(target: Destination, message: string, cover?: string): Promise<boolean>
  warn(message: string): void
  debug(message: string): void
}

interface Job {
  push: Push
  target: Destination
  created: number
  expires: number
  attempts: number
}

interface Queue {
  jobs: Map<string, Job>
  running: boolean
  cancel?: () => void
  offline?: boolean
}

function matches(sub: SubscriptionInfo, push: Push) {
  return sub.subscribedUids.includes(push.uid) && (!push.type || sub.pushTypes.includes(push.type))
}

export function createQueue(ctx: Context, store: Subscriptions, config: Config, delivery: Delivery) {
  const queues = new Map<string, Queue>()
  const sent = new Map<string, number>()
  const live = new Map<string, { signature: string, time: number, id: number }>()
  let liveSequence = 0
  const lifetime = (config.pushLifetime ?? 10) * 60000
  const limit = config.queueLimit ?? 256
  const retries = config.maxRetries ?? 2
  let stopped = false

  function schedule(id: string, queue: Queue, delay: number) {
    queue.cancel = ctx.setTimeout(() => {
      queue.cancel = undefined
      run(id, queue)
    }, delay)
  }

  // 每个机器人按先后顺序独立发送，等待期间只保留一个定时器。
  async function run(id: string, queue: Queue) {
    if (stopped || queue.running || queue.cancel) return
    queue.offline = false
    for (const [key, job] of queue.jobs) {
      const { target, expires, push } = job
      const current = store.find(target)
      // 退订后再订阅也不应收到旧队列中的推送。
      if (!current || current.createTime !== job.created || !matches(current, push) || expires <= Date.now()) {
        queue.jobs.delete(key)
        delivery.debug(`跳过失效推送 ${id} ${target.channelId}`)
        continue
      }
      if (!delivery.online(target)) {
        queue.offline = true
        schedule(id, queue, Math.min(15000, expires - Date.now()))
        return
      }

      queue.running = true
      let success = false
      try {
        success = await delivery.send(target, push.message, push.cover)
      } catch (error) {
        delivery.warn(`推送异常 ${id} ${target.channelId} ${String(error)}`)
      } finally {
        queue.running = false
      }
      if (stopped) return

      let delay = 1000
      if (success) {
        queue.jobs.delete(key)
        // 已送达的去重键按写入时间淘汰，保留期从成功时开始。
        if (sent.size >= 8192) sent.delete(sent.keys().next().value)
        sent.set(key, Date.now() + lifetime)
      } else if (!delivery.online(target)) {
        queue.offline = true
        delay = 15000
      } else if (job.attempts < retries) {
        delay = 3000 * 2 ** job.attempts
        job.attempts++
        delivery.debug(`推送失败 ${id} ${target.channelId}，准备第 ${job.attempts} 次重试`)
      } else {
        queue.jobs.delete(key)
        delivery.warn(`推送失败，已达到重试上限 ${id} ${target.channelId}`)
      }
      // 成功后也保留发送间隔，避免紧邻到达的消息连续发送。
      schedule(id, queue, queue.jobs.has(key) ? Math.max(0, Math.min(delay, expires - Date.now())) : delay)
      return
    }
    queues.delete(id)
  }

  ctx.on('bot-status-updated', bot => {
    if (stopped || bot.status !== Universal.Status.ONLINE) return
    for (const selfId of new Set([bot.selfId, bot.user?.id])) {
      if (!selfId) continue
      const id = JSON.stringify([bot.platform, selfId])
      const queue = queues.get(id)
      if (!queue?.offline) continue
      queue.cancel?.()
      queue.cancel = undefined
      run(id, queue)
    }
  })

  ctx.on('dispose', () => {
    stopped = true
    for (const queue of queues.values()) {
      queue.cancel?.()
      queue.jobs.clear()
    }
    queues.clear()
    sent.clear()
    live.clear()
  })

  return (push: Push) => {
    if (stopped) return
    const now = Date.now()
    for (const [key, expires] of sent) {
      if (expires > now) break
      sent.delete(key)
    }
    // 适配器的直播时间是收到事件的时间。多账号同一轮通知共用编号，重新开播则换号。
    if (!push.type) {
      let last = live.get(push.uid)
      if (!last || last.signature !== push.eventId || now - last.time >= 60000) {
        live.delete(push.uid)
        if (live.size >= 2048) live.delete(live.keys().next().value)
        last = { signature: push.eventId, time: now, id: ++liveSequence }
        live.set(push.uid, last)
      }
      push = { ...push, eventId: 'live:' + last.id }
    }
    let dropped = 0
    for (const sub of store.data.subscribed) {
      if (!matches(sub, push)) continue
      const { platform, selfId, channelId, createTime } = sub
      const id = JSON.stringify([platform, selfId])
      const key = JSON.stringify([id, channelId, createTime, push.uid, push.eventId])
      const queue: Queue = queues.get(id) ?? { jobs: new Map(), running: false }
      if (sent.has(key) || queue.jobs.has(key)) continue
      if (queue.jobs.size >= limit) {
        dropped++
        continue
      }
      queue.jobs.set(key, {
        target: { platform, selfId, channelId }, created: createTime,
        push, expires: now + lifetime, attempts: 0,
      })
      queues.set(id, queue)
      run(id, queue)
    }
    if (dropped) delivery.warn(`推送队列已满，本次跳过 ${dropped} 条`)
  }
}
