import type { Context } from 'koishi'

import type { PluginLogger } from './logger'
import { TABLE_NAME } from './types'

// 不向 model.extend 注册强制索引，避免历史重复行使 Minato 的 prepared() 一直失败。
const index = {
  name: 'command_alias_binding_unique',
  unique: true,
  keys: { platform: 'asc', groupId: 'asc', alias: 'asc', rawCommand: 'asc' },
} as const

export async function ensureBindingIndex(ctx: Context, logger: PluginLogger) {
  const driver = ctx.database.select(TABLE_NAME).driver
  const keys = Object.keys(index.keys)
  const installed = async () => (await driver.getIndexes(TABLE_NAME)).some(item =>
    item.unique && Object.keys(item.keys).length === keys.length &&
    keys.every(key => Object.prototype.hasOwnProperty.call(item.keys, key)))

  try {
    if (await installed()) return
    try {
      await driver.createIndex(TABLE_NAME, index)
    } catch (error: unknown) {
      // 其他进程可能刚建好相同索引，先复查，绝不删除或修改已有索引。
      if (!await installed()) throw error
    }
  } catch (error: unknown) {
    logger.warn('暂时无法创建别名联合唯一索引，将使用进程内共享队列查重，重载时重试', error)
  }
}
