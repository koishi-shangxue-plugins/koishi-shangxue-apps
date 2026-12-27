import type { Context } from 'koishi'
import type { Config } from './index'
import type { Dialogue } from './types'
import { ImageCleanup, type CleanupLogger } from './cleanup'

interface Rule {
  dialogue: Dialogue
  pattern?: RegExp
}

export class DialogueStore {
  private tail = Promise.resolve()
  private readonly images: ImageCleanup
  rules: Rule[] = []
  stopped = false

  constructor(private ctx: Context, config: Config, private logs: CleanupLogger) {
    this.images = new ImageCleanup(ctx.baseDir, config, logs, () => this.stopped)
    ctx.on('dispose', async () => {
      this.stopped = true
      await this.tail
      this.rules = []
    })
  }

  // 同一实例内串行执行写入和刷新，失败不会阻塞后续操作。
  private run<T>(action: () => Promise<T>) {
    const result = this.tail.then(() => {
      if (this.stopped) throw new Error('插件已卸载')
      return action()
    })
    this.tail = result.then(() => {}, () => {})
    return result
  }

  start() {
    return this.run(async () => {
      const rows = await this.refresh()
      if (this.stopped) return
      this.logs.info(`插件已启动，成功加载 ${rows.length} 条对话。`)
      await this.images.collect(rows)
    })
  }

  list() {
    return this.run(() => this.refresh())
  }

  edit(write: () => Promise<unknown>) {
    return this.run(async () => {
      await write()
      if (!this.stopped) await this.refresh()
      return { success: true }
    })
  }

  private async refresh() {
    const rows = await this.ctx.database.get('webdialogue', {})
    if (this.stopped) return rows
    const rules: Rule[] = []
    for (const dialogue of rows) {
      try {
        const pattern = dialogue.type === 'regexp' ? new RegExp(dialogue.question) : undefined
        rules.push({ dialogue, pattern })
      } catch {
        this.logs.warn(`跳过正则表达式无效的问答 #${dialogue.id}`)
      }
    }
    await this.images.restoreReferenced(rows)
    if (!this.stopped) this.rules = rules
    return rows
  }
}
