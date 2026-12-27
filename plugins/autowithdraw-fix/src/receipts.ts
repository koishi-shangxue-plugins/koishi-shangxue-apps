import type { Bot, Context } from 'koishi'

type Options = NonNullable<Parameters<Bot['createMessage']>[3]>
type Messages = Awaited<ReturnType<Bot['createMessage']>>
type RecordIds = (ids: string[]) => Promise<void>
interface Receipt {
  record?: RecordIds
}

export function registerReceipts(ctx: Context, platforms: string[], report: (error: unknown) => void) {
  // 每次调用独占回执对象，其他插件浅拷贝 options 后仍可关联原请求。
  const slot = Symbol('autowithdraw.receipt')
  type TrackedOptions = Options & { [slot]?: Receipt }
  const installed = new Map<number, () => void>()

  function attach(bot: Bot) {
    if (installed.has(bot.sn) || !platforms.includes(bot.platform ?? bot.adapterName)) return
    const original = bot.createMessage
    const descriptor = Object.getOwnPropertyDescriptor(bot, 'createMessage')
    let active = true

    // Satori 的 sendMessage 会将 createMessage 返回的消息映射为 ID。
    const wrapped: Bot['createMessage'] = async function (this: Bot, channelId, content, referrer, options) {
      if (!active || !options?.session) return original.call(this, channelId, content, referrer, options)
      const receipt: Receipt = {}
      const tracked: TrackedOptions = { ...options, [slot]: receipt }
      const messages: Messages = await original.call(this, channelId, content, referrer, tracked)
      if (active && receipt.record) {
        try {
          const ids = messages.flatMap(message => message.id ? [message.id] : [])
          if (ids.length) await receipt.record(ids)
        } catch (error) {
          // 撤回跟踪失败不能改变已经成功的发送结果。
          report(error)
        }
      }
      return messages
    }

    bot.createMessage = wrapped
    installed.set(bot.sn, () => {
      active = false
      // 热更新时保留其他插件后来安装的包装。
      if (Object.getOwnPropertyDescriptor(bot, 'createMessage')?.value !== wrapped) return
      if (descriptor) Object.defineProperty(bot, 'createMessage', descriptor)
      else Reflect.deleteProperty(bot, 'createMessage')
    })
  }

  for (const bot of ctx.bots) attach(bot)
  ctx.on('bot-added', attach)
  ctx.on('login-added', session => attach(session.bot))
  ctx.on('bot-removed', bot => {
    installed.get(bot.sn)?.()
    installed.delete(bot.sn)
  })
  ctx.on('dispose', () => {
    for (const detach of installed.values()) detach()
    installed.clear()
  })

  return (options: Options): Receipt | undefined => {
    const tracked: TrackedOptions = options
    return tracked[slot]
  }
}
