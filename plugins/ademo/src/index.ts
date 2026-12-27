import { Context, Logger, Schema, Session } from 'koishi'

export const name = 'ademo'
export const reusable = false
export const filter = true

export const inject = {
  optional: [''],
  required: ['']
}

export const usage = `
`;

const logger = new Logger(`DEV:${name}`);

export interface Config {
  debugLogging?: boolean;
}

export const Config: Schema<Config> = Schema.intersect([
  // 兼容旧配置，显式填写的新开关优先。
  Schema.transform(Schema.object({ loggerinfo: Schema.boolean(), debugLogging: Schema.boolean() }),
    (data): { debugLogging?: boolean } => data.debugLogging == null && data.loggerinfo != null ? { debugLogging: data.loggerinfo } : {}, true).hidden(),
  Schema.object({
  }).description("基础设置"),
  Schema.object({
    debugLogging: Schema.boolean().default(false).description("日志调试模式").experimental(),
  }).description("调试设置"),
])

export function apply(ctx: Context, config: Config) {
  // write your plugin here
  ctx.on('ready', () => {

    function logInfo(message: string, ...args: unknown[]) {
      if (config.debugLogging) {
        logger.info(message, ...args);
      }
    }

  })
}
