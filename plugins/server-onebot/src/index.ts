import { Context, Schema } from 'koishi'
import { OneBotService } from './server'
import type { QQTextImageLayout } from './types'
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
  autoPassiveReply?: boolean
  passiveReplyTtl?: number
  qqTextImageLayout?: QQTextImageLayout
  qqIdQueries?: boolean
  statuscommand: boolean
  loggerinfo: boolean
}

export const Config: Schema<Config> = Schema.intersect([
  Schema.object({
    selfId: Schema.string().description('机器人的账号 （`QQ号`）<br>用于转发给其他 OneBot 后端时显示。').pattern(/^(?:[1-9]\d{4,13})$/).required(),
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
    heartbeat: Schema.object({
      enabled: Schema.boolean().default(true).description('启用心跳'),
      interval: Schema.number().default(5000).description('心跳间隔 (毫秒)'),
    }).description('心跳设置'),
    autoPassiveReply: Schema.boolean().default(true).description('自动注入 QQ 官方机器人被动回复上下文（`msg_id`）<br>针对 `qq` / `qqguild` 平台，在发消息未显式携带 `reply` 段时自动附带最近一条未过期的入站消息上下文。'),
    passiveReplyTtl: Schema.number().min(1).max(300).default(290).description('被动回复上下文缓存有效期（秒）<br>建议略小于 QQ 官方 5 分钟（300 秒）窗口，默认 290 秒。'),
    qqTextImageLayout: Schema.union([
      Schema.const('markdown' as const).description('按插件原始顺序排版（图在前走富媒体，文在前走原生 Markdown，失败自动回落）'),
      Schema.const('media' as const).description('单气泡富媒体 msg_type: 7（统一先图后文，兼容所有 QQ 官方适配器）'),
      Schema.const('original' as const).description('保持原始元素顺序（不做 Markdown 转换与重排）'),
    ]).default('markdown').description('QQ 官方平台图文混排策略<br>仅对 `qq` 平台同时包含文字与图片的消息生效。`markdown` 模式下：插件为「图在上、文在下」时直接走 `msg_type: 7` 单气泡；插件为「文在上、图在下」或混合顺序时自动通过 `adapter-qq-crack` 的原生 Markdown 单气泡按原顺序发送，无权限或发送失败时自动回落到单气泡富媒体模式。'),
    qqIdQueries: Schema.boolean().default(true).description('允许 QQ 群主和管理员使用 `@机器人 群号` 和 `@机器人 @成员 查询`。查询结果在群内可见。'),
    statuscommand: Schema.boolean().default(false).description("注册状态指令"),
    loggerinfo: Schema.boolean().default(false).description("日志调试模式 `提issue时请开启此项，并付上完整日志`").experimental(),
  })
])

export function apply(ctx: Context, config: Config) {

  logInfo = (message: any, ...args: any[]) => {
    if (config.loggerinfo) {
      ctx.logger.info(message, ...args);
    }
  };
  loggerInfo = (message: any, ...args: any[]) => {
    ctx.logger.info(message, ...args);
  };
  loggerError = (message: any, ...args: any[]) => {
    ctx.logger.error(message, ...args);
  };


  ctx.model.extend('binding', {
    botselfid: 'string'
  })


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
export * from './message-id-mapper'
export * from './passive-reply-cache'
export * from './action'
export * from './network'
