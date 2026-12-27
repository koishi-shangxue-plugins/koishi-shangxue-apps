import { Context } from 'koishi'

import { Config, inject, isCommandTrigger, isScheduleTrigger, name, usage } from './config'
import type { Config as PluginConfig } from './config'
import { createPluginLogger } from './logger'
import { registerBackupCommand } from './commands'
import { registerBackupScheduler } from './scheduler'
import { createBackupRunner } from './backup'

export { Config, inject, name, usage }
export type { Config as PluginConfig } from './config'

export function apply(ctx: Context, config: PluginConfig): void {
  const logger = createPluginLogger(ctx, config)
  const performBackup = createBackupRunner(ctx, config, logger)

  ctx.on('ready', () => {
    if (isCommandTrigger(config.triggerMode)) {
      registerBackupCommand(ctx, performBackup)
    } else {
      logger.debug('备份指令已关闭，不再注册备份命令')
    }

    registerBackupScheduler(ctx, config, performBackup)

    if (isScheduleTrigger(config.triggerMode) && !ctx.cron) {
      logger.warn('未检测到 cron 服务，自动备份不会执行；请安装并启用 cron 插件')
    }
  })
}
