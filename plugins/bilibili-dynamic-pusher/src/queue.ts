import type { Context } from 'koishi'
import type { SubscriptionInfo } from './index'
import type { Subscriptions } from './subscriptions'

type Sender = (target: SubscriptionInfo, message: string, cover?: string) => Promise<boolean>

export function createQueue(ctx: Context, store: Subscriptions, send: Sender, onError: (error: unknown) => void) {
  let queue = Promise.resolve()
  let stopped = false
  let wake: (() => void) | undefined

  ctx.on('dispose', () => {
    stopped = true
    wake?.()
    wake = undefined
  })

  function pause() {
    return new Promise<void>(resolve => {
      if (stopped) return resolve()
      const cancel = ctx.setTimeout(() => {
        wake = undefined
        resolve()
      }, 1000)
      wake = () => {
        cancel()
        resolve()
      }
    })
  }

  // 动态与直播共用一条队列，只捕获匹配的订阅，不保留原始事件。
  return (uid: string, message: string, cover?: string, type?: string) => {
    if (stopped) return
    const matches = (sub: SubscriptionInfo) => sub.subscribedUids.includes(uid)
      && (!type || sub.pushTypes.includes(type))
    const selected = store.data.subscribed.filter(matches)
    if (!selected.length) return
    queue = queue.then(async () => {
      for (const target of selected) {
        if (stopped) return
        // 排队期间可能发生退订或删除，需要按最新状态核对。
        const current = store.find(target)
        if (!current || current.createTime !== target.createTime || !matches(current)) continue
        await send(current, message, cover)
        await pause()
      }
    }).catch(onError)
    return queue
  }
}
