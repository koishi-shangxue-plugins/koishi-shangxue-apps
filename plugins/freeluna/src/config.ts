import { Schema } from 'koishi'
import type { Config } from './types'

const defaultApiKeys = [
  { token: 'sk-freeluna-default' },
]

export const ConfigSchema: Schema<Config> = Schema.intersect([
  // 兼容旧配置，显式填写的新开关优先。
  Schema.transform(Schema.object({ loggerInfo: Schema.boolean(), verboseLogging: Schema.boolean() }),
    (data): { verboseLogging?: boolean } => data.verboseLogging == null && data.loggerInfo != null ? { verboseLogging: data.loggerInfo } : {}, true).hidden(),
  Schema.transform(Schema.object({ loggerDebug: Schema.boolean(), debugLogging: Schema.boolean() }),
    (data): { debugLogging?: boolean } => data.debugLogging == null && data.loggerDebug != null ? { debugLogging: data.loggerDebug } : {}, true).hidden(),
  Schema.object({
    basePath: Schema.string()
      .default('/freeluna')
      .description('插件基础路由前缀，所有路由都挂载在此路径下'),
    remoteIndexUrl: Schema.string().role('link')
      .default('https://cdn.jsdelivr.net/gh/koishi-shangxue-plugins/koishi-shangxue-apps@latest/plugins/freeluna/public/index.json')
      .description('远程提供商注册表 URL（JSON 格式）<br>插件启动时加载一次，重启插件可刷新'),
    apiKeys: Schema.array(Schema.object({
      token: Schema.string().description('API Key 令牌'),
    })).role('table')
      .default(defaultApiKeys)
      .description('API Key 列表<br>只有携带有效 Key（Bearer Token）的请求才会被处理'),
  }).description('基础设置'),

  Schema.object({
    testEnabled: Schema.boolean().default(false).description('是否注册测试指令'),
  }).description('测试指令设置'),
  Schema.union([
    Schema.object({
      testEnabled: Schema.const(true).required(),
      testCommand: Schema.string().default("freeluna.test")
        .description('测试指令名称'),
      testModel: Schema.dynamic('freeluna.testmodels')
        .description('测试使用的模型（需要等待加载一会才显示）'),
    }),
    Schema.object({
      testEnabled: Schema.const(false)
    }),
  ]),

  Schema.object({
    localDebug: Schema.boolean().experimental()
      .default(false)
      .description('本地调试模式：启用后从本地 public/ 目录加载提供商配置和 JS，而非远程 URL'),
    verboseLogging: Schema.boolean().experimental()
      .default(false)
      .description('启用详细日志输出'),
    debugLogging: Schema.boolean().experimental()
      .default(false)
      .description('启用调试日志模式（包含请求/响应详情）')
      .experimental(),
  }).description('日志设置'),
])
