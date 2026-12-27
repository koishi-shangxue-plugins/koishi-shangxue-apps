import { type Context, Logger } from 'koishi'
import type { Config } from './types'

const logger = new Logger('Development:adapter-nextchat-dev')

// 全局日志函数
export let loggerError: (message: string, ...args: unknown[]) => void;
export let loggerInfo: (message: string, ...args: unknown[]) => void;
export let logInfo: (message: string, ...args: unknown[]) => void;
export let logDebug: (message: string, ...args: unknown[]) => void;

// 初始化日志函数
export function initLogger(ctx: Context, config: Config) {
  logInfo = (message: string, ...args: unknown[]) => {
    if (config.verboseLogging) {
      logger.info(message, ...args);
    }
  };
  loggerInfo = (message: string, ...args: unknown[]) => {
    ctx.logger.info(message, ...args);
  };
  loggerError = (message: string, ...args: unknown[]) => {
    ctx.logger.error(message, ...args);
  };
  logDebug = (message: string, ...args: unknown[]) => {
    if (config.debugLogging) {
      logger.info(message, ...args);
    }
  };
}