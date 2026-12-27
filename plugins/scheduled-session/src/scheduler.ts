import { Bot, Context, Universal } from 'koishi'

import type { Config, ScheduleTask } from './config'
import type { PluginLogger } from './logger'
import { nextOccurrence, parseStart } from './recurrence'
import { createScheduledSession } from './session'

function findOnlineBot(ctx: Context, botId: string): Bot<Context> | undefined {
  return ctx.bots.find(bot => bot.status === Universal.Status.ONLINE &&
    (bot.sid === botId || bot.selfId === botId || bot.user?.id === botId))
}

async function executeTask(ctx: Context, bot: Bot<Context>, task: ScheduleTask, index: number, logger: PluginLogger) {
  try {
    const session = createScheduledSession(bot, task)
    ctx.emit('message-created', session)
    if (task.iscommand) {
      await session.execute(task.executecommand)
      logger.debug(`[任务 ${index}] 已执行指令: ${task.executecommand}`)
    } else {
      await session.send(task.executecommand)
      logger.debug(`[任务 ${index}] 已发送内容: ${task.executecommand}`)
    }
  } catch (error) {
    logger.error(`[任务 ${index}] 定时任务执行失败`, error)
  }
}

export function registerScheduler(ctx: Context, config: Config, logger: PluginLogger): () => void {
  let disposed = false
  const timers = new Map<number, () => void>()

  function start(task: ScheduleTask, index: number) {
    const anchor = parseStart(task)
    let offline = false

    function schedule() {
      if (disposed) return
      const now = new Date()
      const deadline = nextOccurrence(task, anchor, now)
      if (!Number.isFinite(new Date(deadline).getTime())) {
        logger.error(`[任务 ${index}] 开始时间或间隔无效: ${task.scheduletime}`)
        return
      }
      if (deadline <= now.getTime()) {
        logger.warn(`[任务 ${index}] 执行时间已过，跳过: ${task.scheduletime}`)
        return
      }
      logger.debug(`[任务 ${index}] 已安排执行时间: ${new Date(deadline).toLocaleString()}`)

      function tick() {
        timers.delete(index)
        if (disposed) return
        const remaining = deadline - Date.now()
        if (remaining > 0) {
          // 分段等待并复核目标时间，避免超过 Node 单次延时上限。
          timers.set(index, ctx.setTimeout(tick, Math.min(remaining, 0x7fffffff)))
          return
        }

        // 到点才取当前在线实例，离线期间跳过本轮，重连后按原周期继续。
        const bot = findOnlineBot(ctx, task.botId)
        if (!bot) {
          if (!offline) logger.warn(`[任务 ${index}] 机器人离线，跳过本次执行: ${task.botId}`)
          offline = true
          if (task.every !== 'once') schedule()
          return
        }
        offline = false
        void executeTask(ctx, bot, task, index, logger).finally(() => {
          // 任务完成后再计算下一轮，避免慢指令重叠或卸载后重新挂载。
          if (task.every !== 'once') schedule()
        })
      }
      timers.set(index, ctx.setTimeout(tick, Math.min(deadline - now.getTime(), 0x7fffffff)))
    }

    schedule()
  }

  if (config.enablescheduletable && config.scheduletable?.length) {
    ctx.on('ready', () => {
      if (disposed) return
      logger.info('定时任务插件已启动')
      config.scheduletable?.forEach(start)
    })
  }

  return () => {
    disposed = true
    for (const cancel of timers.values()) cancel()
    timers.clear()
  }
}
