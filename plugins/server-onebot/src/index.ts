import { Context, Schema } from 'koishi'
import { OneBotService } from './server'
import type { TextImageLayout } from './types'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { } from '@koishijs/plugin-notifier'

export const name = 'server-onebot'
export const reusable = false
export const filter = true

declare module 'koishi' {
  interface Context {
    onebot: OneBotService
  }
}

export const inject = {
  required: ['server', 'database', 'logger'],
  optional: ['notifier']
}

export const usage = (() => {
  try {
    return readFileSync(resolve(__dirname, './../data/usage.md'), 'utf-8')
  } catch {
    return ''
  }
})();

export let loggerError: (message: any, ...args: any[]) => void = () => {};
export let loggerInfo: (message: any, ...args: any[]) => void = () => {};
export let logInfo: (message: any, ...args: any[]) => void = () => {};

export interface Config {
  selfId: string
  selfname?: string
  groupname?: string
  appName?: string
  enabledWs: boolean
  enabledWsReverse: boolean
  path?: string
  token?: string
  connections?: Array<{
    enabled: boolean
    url: string
    name?: string
    token?: string
  }>
  reconnectInterval?: number
  maxReconnectAttempts?: number
  heartbeat?: {
    enabled: boolean
    interval: number
  }
  overflowMode?: boolean
  autoPassiveReply?: boolean
  passiveReplyTtl?: number
  textImageLayout?: TextImageLayout
  idQueries?: boolean
  statuscommand: boolean
  debugLogging: boolean
}

export const Config: Schema<Config> = Schema.intersect([
  // 兼容旧配置，显式填写的新开关优先。
  Schema.transform(Schema.object({ loggerinfo: Schema.boolean(), debugLogging: Schema.boolean() }),
    (data): { debugLogging?: boolean } => data.debugLogging == null && data.loggerinfo != null ? { debugLogging: data.loggerinfo } : {}, true).hidden(),
  Schema.object({
    selfId: Schema.string().description('OneBot 服务对外显示的数字账号<br>用于转发给其他 OneBot 后端时显示。').pattern(/^(?:[1-9]\d{4,13})$/).required(),
    selfname: Schema.string().description('机器人的名称<br>用于转发给其他 OneBot 后端时显示。').default('Bot of Koishi'),
    groupname: Schema.string().description('默认的群组名称<br>用于转发给其他 OneBot 后端时显示。').default('koishi-channel'),
    appName: Schema.string().description('OneBot 客户端名称<br>用于标识此 OneBot 实现的名称。<br>（部分后端会以此判断连接，请保持默认的伪造标识。）').default('Lagrange.OneBot'),
  }).description('基础配置'),

  Schema.object({
    enabledWs: Schema.boolean().default(false).description('启用 `WebSocket 服务器`'),
    enabledWsReverse: Schema.boolean().default(false).description('启用 `反向 WebSocket 客户端`'),
  }).description('连接设置'),
  Schema.union([
    Schema.object({
      enabledWs: Schema.const(true).required(),
      path: Schema.string().default('/onebotserver').description('WebSocket 服务路径。<br>默认地址: `ws://localhost:5140/onebotserver`'),
      token: Schema.string().role('secret').pattern(/^\S*$/).description('用于验证的字段。`不包含空格`'),
    }).description('WebSocket 服务器设置'),
    Schema.object({
      enabledWs: Schema.const(false),
    }).description(''),
  ]),
  Schema.union([
    Schema.object({
      enabledWsReverse: Schema.const(true).required(),
      connections: Schema.array(Schema.object({
        enabled: Schema.boolean().default(true).description('启用'),
        name: Schema.string().description('名称（仅标识）'),
        url: Schema.string().description('反向 WebSocket 地址'),
        token: Schema.string().role('secret').pattern(/^\S*$/),
      })).role('table').description('反向 WebSocket 配置<br>例如：`ws://localhost:2536/OneBotv11`、`ws://localhost:6199/ws`等<br>token应避免空格').default([]),
      reconnectInterval: Schema.number().default(3000).description('重连间隔 (毫秒)'),
      maxReconnectAttempts: Schema.number().default(10).description('最大重连尝试次数，超过后将放弃连接<br>重启插件以重新连接'),
    }).description('反向 WebSocket 客户端设置'),
    Schema.object({
      enabledWsReverse: Schema.const(false),
    }).description(''),
  ]),

  Schema.object({
    overflowMode: Schema.boolean().default(false).description('解析字符串中的 CQ 码，并在正向 WebSocket 连接时发送生命周期事件。'),
    autoPassiveReply: Schema.boolean().default(true).description('未显式引用时，使用同一账号、同一会话最近收到的消息作为回复上下文。'),
    passiveReplyTtl: Schema.number().min(1).max(300).default(290).description('回复上下文有效期（秒）。'),
    textImageLayout: Schema.union([
      Schema.const('original' as const).description('保持原始元素顺序'),
      Schema.const('media' as const).description('单图优先放在文字前'),
      Schema.const('markdown' as const).description('编码器支持时使用 Markdown，失败时使用富媒体排版'),
    ]).default('original').description('图文排版。Markdown 模式可能读取客户端指定的本地或远程图片。'),
    idQueries: Schema.boolean().default(false).description('允许群主和管理员使用「@机器人 群号」和「@机器人 @成员 查询」。回复包含群内公开可见的原始 ID 和映射 ID。'),
  }).description('消息转换'),

  Schema.object({
    heartbeat: Schema.object({
      enabled: Schema.boolean().default(true).description('启用心跳'),
      interval: Schema.number().default(5000).description('心跳间隔 (毫秒)'),
    }).description('心跳设置'),
    statuscommand: Schema.boolean().default(false).description("注册状态指令"),
    debugLogging: Schema.boolean().default(false).description("日志调试模式 `提issue时请开启此项，并付上完整日志`").experimental(),
  })
])

export function apply(ctx: Context, config: Config) {

  // Socket close callbacks may fire after Koishi has disposed the context.
  const logger = ctx.logger
  logInfo = (message: any, ...args: any[]) => {
    if (config.debugLogging) {
      logger.info(message, ...args);
    }
  };
  loggerInfo = (message: any, ...args: any[]) => {
    logger.info(message, ...args);
  };
  loggerError = (message: any, ...args: any[]) => {
    logger.error(message, ...args);
  };


  const hasValidConfig = checkConfiguration(config)

  if (!hasValidConfig && ctx.notifier) {

    startAutoShutdown(ctx)
    return
  }



  ctx.plugin(OneBotService, config)
  if (config.statuscommand) {
    ctx.command('onebot.status', ' OneBot ')
      .action(() => {
        const status = ctx.onebot.getStatus()
        let result = `OneBot Server Status:
WebSocket Server: ${status.wsServer.enabled ? `Enabled (${status.wsServer.clientCount} clients)` : 'Disabled'}
Reverse WebSocket Clients: ${status.wsClients.enabled ? `${status.wsClients.connected}/${status.wsClients.total} Connected` : 'Disabled'}`

        if (status.wsClients.enabled && status.wsClients.details.length > 0) {
          result += '\n  Client Details:'
          for (const client of status.wsClients.details) {
            const statusText = client.connected ? 'Connected' :
              client.canReconnect ? `Reconnecting (${client.reconnectAttempts}/${client.maxReconnectAttempts})` :
                client.isStopped ? 'Stopped' : 'Failed'
            const displayName = client.name ? `${client.name} (${client.url})` : client.url
            result += `\n    - ${displayName}: ${statusText}`
          }
        }

        result += `\n  Heartbeat: ${status.heartbeat.enabled ? `Enabled (${status.heartbeat.interval}ms)` : 'Disabled'}`
        return result
      })
  }

}




function checkConfiguration(config: Config): boolean {

  const wsServerEnabled = config.enabledWs === true
  const wsReverseEnabled = config.enabledWsReverse === true

  if (!wsServerEnabled && !wsReverseEnabled) {
    return false
  }


  if (wsReverseEnabled) {
    if (!config.connections || config.connections.length === 0) {
      return false
    }


    const enabledConnections = config.connections.filter(conn =>
      conn && conn.enabled && conn.url && conn.url.trim() !== ''
    )

    if (enabledConnections.length === 0) {
      return false
    }
  }

  return true
}




async function startAutoShutdown(ctx: Context): Promise<void> {
  const notifier = ctx.notifier?.create()

  if (!notifier) {
    logInfo('OneBot Server: notifier is unavailable, stopping the plugin.')
    ctx.scope.dispose()
    return
  }

  let countdown = 4

  const updateNotification = () => {
    notifier.update(`Invalid connection settings. The plugin will stop in ${countdown} seconds...`)
  }


  while (countdown > 0) {
    updateNotification()
    try {
      await ctx.sleep(1000)
      countdown--
    } catch {

      return
    }
  }


  loggerInfo('OneBot Server: invalid connection settings, stopping...')
  ctx.scope.dispose()
}

export * from './types'
export * from './server'
export * from './utils'
export * from './action'
export * from './network'
