import type { Context, Session } from 'koishi'

interface Reply {
  bot: Session['bot']
  channelId: string
  id: string
  cancel?: () => void
}

interface Origin {
  withdrawn: boolean
  replies: Map<string, Reply>
  cancel?: () => void
}

export function originKey(session: Pick<Session, 'platform' | 'selfId' | 'channelId' | 'messageId'>) {
  if (!session.messageId || !session.channelId) return
  return JSON.stringify([session.platform, session.selfId, session.channelId, session.messageId])
}

export function createTracker(
  ctx: Context, expire: number, autoExpire: number | undefined,
  onError: (id: string, error: unknown) => void,
) {
  const records = new Map<string, Origin>()
  let stopped = false

  ctx.on('dispose', () => {
    stopped = true
    records.clear()
  })

  // 长延时分段等待，定时器由当前插件实例托管。
  function schedule(seconds: number, action: () => void) {
    const end = Date.now() + Math.max(0, seconds) * 1000
    let cancel: () => void
    function wait() {
      cancel = ctx.setTimeout(() => {
        if (stopped) return
        if (end > Date.now()) wait()
        else action()
      }, Math.min(0x7fffffff, Math.max(0, end - Date.now())))
    }
    wait()
    return () => cancel()
  }

  function begin(key: string): Origin {
    const record: Origin = records.get(key) ?? { withdrawn: false, replies: new Map() }
    record.cancel?.()
    records.set(key, record)
    record.cancel = schedule(expire, () => {
      if (records.get(key) === record) records.delete(key)
    })
    return record
  }

  // 定时与手动撤回只允许一方取走这一条回复。
  async function remove(record: Origin, key: string) {
    const reply = record.replies.get(key)
    if (stopped || !reply) return
    record.replies.delete(key)
    reply.cancel?.()
    try {
      await reply.bot.deleteMessage(reply.channelId, reply.id)
    } catch (error) {
      onError(reply.id, error)
    }
  }

  async function withdraw(key: string) {
    if (stopped) return
    // 原消息可能在首条回复发出前就已撤回。
    const record = begin(key)
    record.withdrawn = true
    for (const id of record.replies.keys()) await remove(record, id)
  }

  async function sent(key: string, pending: Origin, output: Session, ids: string[]) {
    if (stopped) return
    // 等待回执期间可能已经撤回，或旧关联已到期。
    const record = pending.withdrawn ? pending : begin(key)
    const { bot, channelId } = output
    for (const id of new Set(ids)) {
      if (!id || stopped) continue
      const replyKey = JSON.stringify([output.platform, output.selfId, channelId, id])
      if (record.replies.has(replyKey)) continue
      const reply: Reply = { bot, channelId, id }
      record.replies.set(replyKey, reply)
      if (record.withdrawn) {
        await remove(record, replyKey)
      } else if (autoExpire !== undefined) {
        // 关联过期不影响各条回复自己的定时撤回。
        reply.cancel = schedule(autoExpire, () => void remove(record, replyKey))
      }
    }
  }

  return {
    begin, sent, withdraw,
    withdrawn: (key: string) => records.get(key)?.withdrawn ?? false,
    get size() { return records.size },
  }
}
