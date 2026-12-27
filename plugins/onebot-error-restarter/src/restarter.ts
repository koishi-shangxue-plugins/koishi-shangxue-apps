import {} from '@koishijs/loader'
import { Bot, Context, Universal } from 'koishi'

import type { Config } from './config'
import type { DebugLogger } from './logger'

const TARGET_PATTERN = /_request is not a function/

function isTargetError(error: unknown) {
  return error instanceof Error && TARGET_PATTERN.test(error.message)
}

function hasRequest(bot: Bot) {
  return typeof bot.internal?._request === 'function'
}

export function registerRestarter(ctx: Context, config: Config, log: DebugLogger) {
  // sn 区分同一账号重新加载前后的机器人实例。
  const ready = new Set<number>()
  const pending = new Map<number, () => void>()
  // Koishi 全量重载时会传递 envData，避免每次重载都重置冷却时间。
  const shared: { onebotErrorRestarter?: Record<string, number> } = ctx.loader?.envData ?? {}
  const lastRestart = shared.onebotErrorRestarter ??= {}
  let disposed = false
  let restarting = false

  const cancel = (sn: number) => {
    pending.get(sn)?.()
    pending.delete(sn)
  }

  const reset = (bot: Bot) => {
    ready.delete(bot.sn)
    cancel(bot.sn)
  }

  const checkBot = (bot: Bot) => {
    if (disposed || restarting || bot.platform !== 'onebot') return
    if (bot.status !== Universal.Status.ONLINE) return reset(bot)

    const { sn, sid } = bot
    // 反向 WS 在集群连入后才挂载 _request，首次就绪前不触发重启。
    if (hasRequest(bot)) {
      ready.add(sn)
      cancel(sn)
      return
    }
    if (!ready.has(sn) || pending.has(sn)) return
    if (Date.now() - (lastRestart[sid] ?? 0) < config.cooldown) return

    log('检测到在线 OneBot 请求函数失效，等待复查', sid)
    const dispose = ctx.setTimeout(() => {
      pending.delete(sn)
      if (disposed || restarting || !ready.has(sn)) return
      // 延迟期间可能已恢复、断开或更换实例。
      const current = ctx.bots[sid]
      if (current?.sn !== sn || current.status !== Universal.Status.ONLINE) return reset(bot)
      if (hasRequest(current)) return

      restarting = true
      lastRestart[sid] = Date.now()
      log('OneBot 请求函数仍不可用，正在重启 Koishi', sid)
      try {
        ctx.loader.fullReload()
      } catch (error) {
        restarting = false
        log('重启 Koishi 失败', error)
      }
    }, config.restartDelay)
    pending.set(sn, dispose)
  }

  const originalSendMessage = Bot.prototype.sendMessage
  const wrappedSendMessage = async function (this: Bot, ...args: Parameters<Bot['sendMessage']>) {
    try {
      return await originalSendMessage.apply(this, args)
    } catch (error) {
      if (isTargetError(error)) checkBot(this)
      throw error
    }
  }
  Bot.prototype.sendMessage = wrappedSendMessage

  const check = () => {
    for (const bot of ctx.bots) checkBot(bot)
  }
  ctx.on('bot-status-updated', checkBot)
  ctx.on('bot-removed', reset)
  ctx.setInterval(check, config.checkInterval)
  check()

  ctx.on('dispose', () => {
    disposed = true
    if (Bot.prototype.sendMessage === wrappedSendMessage) {
      Bot.prototype.sendMessage = originalSendMessage
    }
    for (const dispose of pending.values()) dispose()
    pending.clear()
    ready.clear()
  })
}
