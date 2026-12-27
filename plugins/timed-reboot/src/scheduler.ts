import {} from '@koishijs/loader'
import { Context, Logger } from 'koishi'
import type { Config } from './config'

function msUntilNextOccurrence(timeStr: string): number {
  const now = new Date()
  const parts = timeStr.split(':').map(Number)
  const h = parts[0] ?? 0
  const m = parts[1] ?? 0
  const s = parts[2] ?? 0

  const target = new Date(now)
  target.setHours(h, m, s, 0)

  if (target.getTime() <= now.getTime()) {
    target.setDate(target.getDate() + 1)
  }

  return target.getTime() - now.getTime()
}

export function registerDailyRestart(ctx: Context, config: Config, logger: Logger): void {
  if (config.intervalMode !== 'daily') return

  const timeStr = config.dailyTime ?? '03:00:00'
  if (!/^(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(timeStr)) {
    logger.warn('每日重启时间无效，已跳过注册')
    return
  }
  const delay = msUntilNextOccurrence(timeStr)
  const triggerAt = new Date(Date.now() + delay)

  logger.info(`每日定时重启已注册，下次触发：${triggerAt.toLocaleString()}（约 ${Math.round(delay / 60000)} 分钟后）`)

  ctx.setTimeout(() => {
    logger.info(`触发每日定时重启，当前时间：${new Date().toLocaleString()}`)
    ctx.loader.fullReload()
  }, delay)
}

export function registerIntervalRestart(ctx: Context, config: Config, logger: Logger): void {
  if (config.intervalMode !== 'custom') return

  const ic = config.intervalConfig
  if (!ic) return
  if (!Number.isFinite(ic.value) || ic.value < 1 || !['hours', 'days'].includes(ic.unit)) {
    logger.warn('重启间隔无效，已跳过注册')
    return
  }

  let intervalMs: number
  let label: string

  if (ic.unit === 'hours') {
    intervalMs = ic.value * 60 * 60 * 1000
    label = `${ic.value} 小时`
  } else {
    intervalMs = ic.value * 24 * 60 * 60 * 1000
    label = `${ic.value} 天`
  }

  const deadline = Date.now() + Math.ceil(intervalMs)
  if (!Number.isSafeInteger(deadline)) {
    logger.warn('重启间隔过大，已跳过注册')
    return
  }
  logger.info(`间隔重启已启用，将每 ${label} 重启一次`)

  // Node 单次延时上限约 24.8 天，分段等待并在触发前核对时间。
  function schedule() {
    const remaining = deadline - Date.now()
    if (remaining > 0) {
      ctx.setTimeout(schedule, Math.min(remaining, 0x7fffffff))
      return
    }
    logger.info(`触发间隔重启，当前时间：${new Date().toLocaleString()}`)
    ctx.loader.fullReload()
  }
  schedule()
}
