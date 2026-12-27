import { Context } from 'koishi'

export interface BackupRunResult {
  ok: boolean
  message: string
}

export type BackupRunner = () => Promise<BackupRunResult>

export function registerBackupCommand(ctx: Context, runner: BackupRunner): void {
  let disposed = false
  ctx.on('dispose', () => { disposed = true })
  ctx.command('备份', { authority: 4 })
    .alias('备份koishi')
    .action(async ({ session }) => {
      const result = await runner()
      if (!disposed) await session.send(result.message)
    })
}
