import type { Context } from 'koishi'

import { ensureBindingIndex } from './binding-index'
import type { PluginLogger } from './logger'
import { TABLE_NAME, type CommandAliasRow } from './types'

export interface AliasEntry {
  rawCommand: string
  alias: string
}

type Binding = Omit<CommandAliasRow, 'id'>
type Group = Map<string, Set<string>>

interface SharedStore {
  users: number
  queue: Promise<void>
  entries: Map<string, Group>
  loaded: boolean
  duplicates: number
}

// 按实际驱动共享缓存和队列，同一进程内的多个插件实例不会各自查重后再写库。
const stores = new WeakMap<object, SharedStore>()

function groupKey(platform: string, groupId: string) {
  return JSON.stringify([platform, groupId])
}

function remember(entries: Map<string, Group>, binding: Binding) {
  const key = groupKey(binding.platform, binding.groupId)
  const group = entries.get(key) ?? new Map<string, Set<string>>()
  const commands = group.get(binding.alias) ?? new Set<string>()
  if (commands.has(binding.rawCommand)) return false
  commands.add(binding.rawCommand)
  group.set(binding.alias, commands)
  entries.set(key, group)
  return true
}

export class AliasStore {
  private readonly state: SharedStore
  private stopped = false

  constructor(
    private readonly ctx: Context,
    private readonly logger: PluginLogger,
  ) {
    ctx.model.extend(TABLE_NAME, {
      id: 'unsigned',
      platform: 'string',
      groupId: 'string',
      rawCommand: 'string',
      alias: 'string',
    }, {
      primary: 'id',
      autoInc: true,
    })

    const driver = ctx.database.select(TABLE_NAME).driver
    this.state = stores.get(driver) ?? {
      users: 0, queue: Promise.resolve(), entries: new Map<string, Group>(), loaded: false, duplicates: 0,
    }
    this.state.users++
    stores.set(driver, this.state)
    ctx.on('dispose', async () => {
      this.stopped = true
      await this.state.queue
      if (--this.state.users === 0) {
        this.state.entries.clear()
        stores.delete(driver)
      }
    })
  }

  private enqueue<T>(action: () => Promise<T>) {
    const task = this.state.queue.then(action)
    this.state.queue = task.then(() => {}, () => {})
    return task
  }

  list(platform: string, groupId: string): AliasEntry[] {
    const group = this.state.entries.get(groupKey(platform, groupId))
    if (!group || this.stopped) return []
    const result: AliasEntry[] = []
    for (const [alias, commands] of group) {
      for (const rawCommand of commands) result.push({ rawCommand, alias })
    }
    return result
  }

  resolveAll(platform: string, groupId: string, alias: string): string[] {
    if (this.stopped) return []
    return Array.from(this.state.entries.get(groupKey(platform, groupId))?.get(alias) ?? [])
  }

  load(): Promise<void> {
    return this.enqueue(async () => {
      if (this.stopped || this.state.loaded) return
      try {
        const rows = await this.ctx.database.get(TABLE_NAME, {}, ['platform', 'groupId', 'alias', 'rawCommand'])
        if (this.stopped) return
        const entries = new Map<string, Group>()
        let duplicates = 0
        for (const row of rows) {
          if (!remember(entries, row)) duplicates++
        }

        this.state.entries = entries
        this.state.duplicates = duplicates
        this.state.loaded = true
        if (duplicates) {
          this.logger.warn(`发现 ${duplicates} 条重复别名记录，已保留原数据。暂用进程内共享队列查重，重复项解除后重试建索引`)
        } else {
          await ensureBindingIndex(this.ctx, this.logger)
        }
      } catch (error: unknown) {
        this.logger.error('加载指令别名数据失败', error)
      }
    })
  }

  add(platform: string, groupId: string, rawCommand: string, alias: string): Promise<string> {
    return this.enqueue(async () => {
      if (this.stopped) return '插件已停用'
      const binding = { platform, groupId, alias, rawCommand }
      const exists = async () => (await this.ctx.database.get(TABLE_NAME, binding, ['id'])).length > 0
      const duplicate = `原指令「${rawCommand}」已绑定别名「${alias}」`
      try {
        let bound = await exists()
        if (this.stopped) return '插件已停用'
        if (!bound) {
          try {
            await this.ctx.database.create(TABLE_NAME, binding)
          } catch (error: unknown) {
            // 并发写入可能已触发唯一约束，只在确认同一绑定存在时按重复处理。
            if (!await exists()) throw error
            bound = true
          }
        }
        remember(this.state.entries, binding)
        return bound ? duplicate : `已添加别名：${alias} -> ${rawCommand}`
      } catch (error: unknown) {
        this.logger.error('添加指令别名失败', error)
        return `添加失败：${error instanceof Error ? error.message : String(error)}`
      }
    })
  }

  remove(platform: string, groupId: string, rawCommand: string, alias: string): Promise<string> {
    return this.enqueue(async () => {
      if (this.stopped) return '插件已停用'
      try {
        const result = await this.ctx.database.remove(TABLE_NAME, { platform, groupId, alias, rawCommand })
        const key = groupKey(platform, groupId)
        const group = this.state.entries.get(key)
        const commands = group?.get(alias)
        const cached = commands?.delete(rawCommand)
        if (!commands?.size) group?.delete(alias)
        if (!group?.size) this.state.entries.delete(key)

        // 只在管理员明确解绑后清除相应记录，其他原指令不受影响。
        const removed = result.removed ?? result.matched ?? Number(!!cached)
        if (removed > 1 && this.state.duplicates) {
          this.state.duplicates = Math.max(0, this.state.duplicates - removed + 1)
          if (!this.state.duplicates && !this.stopped) await ensureBindingIndex(this.ctx, this.logger)
        }
        if (!removed) return `未找到别名：${alias} -> ${rawCommand}`
        return `已删除别名：${alias} -> ${rawCommand}`
      } catch (error: unknown) {
        this.logger.error('删除指令别名失败', error)
        return `删除失败：${error instanceof Error ? error.message : String(error)}`
      }
    })
  }
}
