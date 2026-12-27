import { Context, Schema } from 'koishi'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { } from '@koishijs/plugin-console'
import { } from '@koishijs/plugin-server'
import { registerConsoleEvents } from './console'
import { registerImageUploadRoute } from './upload'
import { registerMiddleware } from './middleware'
import { DialogueStore } from './store'
import type { Dialogue } from './types'

export type { Dialogue, FilterCondition, FilterGroup, FilterField, FilterOperator } from './types'

export const name = 'dialogue-webui'
export const inject = ['database', 'console', 'server', 'logger']
export const usage = readFileSync(join(__dirname, '../data/usage.md'), 'utf-8').split('\n').map(line => line.trimStart()).join('\n')

declare module 'koishi' {
  interface Tables {
    webdialogue: Dialogue
  }
}

export interface Config {
  prepositionMiddleware: boolean
  useStrippedContent: boolean
  debugLogging: boolean
  imagePasteSubdir: string
  cleanupImages: boolean
  imageGraceHours: number
  recycleDays: number
}

export const Config: Schema<Config> = Schema.intersect([
  // 兼容旧配置，显式填写的新开关优先。
  Schema.transform(Schema.object({ debug: Schema.boolean(), debugLogging: Schema.boolean() }),
    (data): { debugLogging?: boolean } => data.debugLogging == null && data.debug != null ? { debugLogging: data.debug } : {}, true).hidden(),
  Schema.object({
    useStrippedContent: Schema.boolean().default(true).description('使用净化后的消息匹配输入<br>开启后，将使用 `session.stripped.content` 进行匹配，可以忽略 at 前缀。'),
    prepositionMiddleware: Schema.boolean().default(false).description('前置中间件模式<br>开启后，本插件 将优先于`其他中间件`执行。'),
    debugLogging: Schema.boolean().default(false).description('开启调试日志（仅用于排查问题）。'),
    imagePasteSubdir: Schema.string().default('default').description('粘贴图片存储子目录<br>实际路径：`data/dialogue-webui/对话/<子目录>/<问答id>/`'),
    cleanupImages: Schema.boolean().default(false).description('启动时回收未引用的粘贴图片，无法确定引用时保留。'),
    imageGraceHours: Schema.number().min(1).step(1).default(24).description('新上传图片保护时间（小时）'),
    recycleDays: Schema.number().min(1).step(1).default(7).description('回收后保留天数，期满后在下次启动清理。'),
  }),
])

export function apply(ctx: Context, config: Config) {
  const logger = ctx.logger(name)
  const logs = {
    debug: (message: string) => { if (config.debugLogging) logger.info(message) },
    info: (message: string) => logger.info(message),
    warn: (message: string) => logger.warn(message),
  }

  ctx.model.extend('webdialogue', {
    id: 'unsigned',
    question: 'string',
    answer: 'text',
    type: 'string',
    filterGroups: 'json',
    scope: 'string',
    contextId: 'string',
  }, { autoInc: true })

  const store = new DialogueStore(ctx, config, logs)
  ctx.on('ready', async () => {
    await store.start()
    if (store.stopped) return

    const disposeUpload = registerImageUploadRoute(ctx, config, logs)
    ctx.on('dispose', disposeUpload)
    ctx.console.addEntry({
      dev: resolve(__dirname, '../client/index.ts'),
      prod: resolve(__dirname, '../dist'),
    })
    registerConsoleEvents(ctx, store)
    registerMiddleware(ctx, config, store, logs)
  })
}
