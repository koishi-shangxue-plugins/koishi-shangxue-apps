import type { Context } from 'koishi'

import type { BackupRunResult, BackupRunner } from './commands'
import type { Config } from './config'
import { commitBackupSnapshot, ensureGitRepository, isGitAvailable } from './git'
import type { PluginLogger } from './logger'
import { createLocalBackup, prepareBackupDirectory, resolveBackupDirectory } from './local'

// 同目录的不同插件实例也要串行，避免同时修改 Git 索引和快照。
const running = new Map<string, Promise<BackupRunResult>>()

export function createBackupRunner(
  ctx: Context,
  config: Config,
  logger: PluginLogger,
): BackupRunner {
  let gitDetection: Promise<boolean> | undefined
  let activeRun: Promise<BackupRunResult> | undefined
  const controller = new AbortController()
  const signal = controller.signal
  ctx.on('dispose', async () => {
    controller.abort()
    await activeRun
  })

  const performBackup = async (): Promise<BackupRunResult> => {
    try {
      signal.throwIfAborted()
      const backupDir = await prepareBackupDirectory(ctx.baseDir, config)
      const gitAvailable = await (gitDetection ??= isGitAvailable(logger))
      signal.throwIfAborted()
      const gitReady = gitAvailable ? await ensureGitRepository(backupDir, logger) : false
      const snapshotTime = new Date().toISOString()

      // 覆盖前先提交当前快照，覆盖后再提交新快照
      const preResult = gitReady
        ? await commitBackupSnapshot(backupDir, `备份前快照 ${snapshotTime}`, logger)
        : null

      signal.throwIfAborted()
      const localResult = await createLocalBackup(ctx, config, logger, signal)
      logger.debug(`本地备份目录：${localResult.backupDir}`)

      const postResult = gitReady
        ? await commitBackupSnapshot(backupDir, `备份后快照 ${snapshotTime}`, logger)
        : null
      const committed = Boolean(preResult?.committed || postResult?.committed)
      const changed = Boolean(preResult?.changed || postResult?.changed)

      if (localResult.skipped.length > 0) {
        logger.debug(`已跳过 ${localResult.skipped.length} 个备份路径`)
      }

      const gitMessage = gitReady
        ? committed ? '，Git 版本历史已记录'
          : changed ? '，Git 记录未生成'
            : '，未发现更改内容。'
        : gitAvailable ? '，Git 仓库不可用' : '，未使用 Git 版本控制'
      const message = `备份完成${gitMessage}`
      logger.info(message)
      return { ok: true, message }
    } catch (error) {
      if (signal.aborted) return { ok: false, message: '已取消备份' }
      logger.error('备份失败：', error)
      return { ok: false, message: '备份失败，请查看日志' }
    }
  }

  return async (): Promise<BackupRunResult> => {
    if (signal.aborted) return { ok: false, message: '插件已卸载' }
    // 短时间内重复触发时复用正在执行的备份，避免 Git 索引锁冲突
    if (activeRun) {
      logger.debug('已有备份任务正在执行，本次指令将复用当前备份结果')
      return activeRun
    }

    let key: string
    try {
      const target = resolveBackupDirectory(ctx.baseDir, config)
      key = process.platform === 'win32' ? target.toLowerCase() : target
    } catch (error) {
      logger.error('备份路径无效', error)
      return { ok: false, message: '备份路径无效' }
    }
    const previous = running.get(key)
    activeRun = Promise.resolve(previous).then(performBackup).finally(() => {
      if (running.get(key) === activeRun) running.delete(key)
      activeRun = undefined
    })
    running.set(key, activeRun)
    return activeRun
  }
}
