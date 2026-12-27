import { Context } from 'koishi'

import { isScheduleTrigger, type Config } from './config'
import type { BackupRunner } from './commands'

export function registerBackupScheduler(
  ctx: Context,
  config: Config,
  runner: BackupRunner,
): void {
  if (!isScheduleTrigger(config.triggerMode)) return

  // cron 自身在注入上下文收集清理函数，避免热重载时重复释放。
  ctx.inject(['cron'], (childCtx) => {
    childCtx.cron(config.cronvalue, () => { void runner() })
  })
}
