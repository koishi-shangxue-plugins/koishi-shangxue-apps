import { Context, h, Logger, Schema, Session } from 'koishi'
import { createRegistry } from './cache'
import { getRequestError } from './request'
import { searchRegistry } from './search'
import { screenshot } from './render'

import { } from 'koishi-plugin-puppeteer'

export const name = 'screenshot-console'
export const inject = ['puppeteer', 'server']

type BoundEmail = {
  userId: string
  email: string
}

export type ColorTheme = 'black' | 'white' | 'gray'

export interface Config {
  registryUrl: string
  proxyUrl: string
  proxyTimeout: number
  cacheDuration: number
  colorTheme: ColorTheme
  boundEmails: BoundEmail[]
  debugLogging: boolean
}

export const Config: Schema<Config> = Schema.intersect([
  // 兼容旧配置，显式填写的新开关优先。
  Schema.transform(Schema.object({ loggerinfo: Schema.boolean(), debugLogging: Schema.boolean() }),
    (data): { debugLogging?: boolean } => data.debugLogging == null && data.loggerinfo != null ? { debugLogging: data.loggerinfo } : {}, true).hidden(),
  Schema.object({
    registryUrl: Schema.string().role('link').default('https://registry.koishi.chat/index.json').description('插件市场索引地址'),
    proxyUrl: Schema.string().role('link').default('https://web-proxy.apifox.cn/api/v1/request').description('HTTP 代理地址'),
    proxyTimeout: Schema.natural().default(15000).description('HTTP 请求超时，单位为毫秒'),
    cacheDuration: Schema.natural().default(30).description('插件市场索引缓存时间，单位为分钟'),
    colorTheme: Schema.union([
      Schema.const('black').description('黑色'),
      Schema.const('white').description('白色'),
      Schema.const('gray').description('灰色'),
    ]).role('radio').default('gray').description('搜索结果颜色主题'),
    boundEmails: Schema.array(Schema.object({
      userId: Schema.string().description('用户 ID，可填写平台前缀'),
      email: Schema.string().description('邮箱地址'),
    })).role('table').default([]).description('用户邮箱映射'),
    debugLogging: Schema.boolean().default(false).description('调试日志开关').experimental(),
  }),
])

const logger = new Logger(name)

function debugLog(enabled: boolean, ...args: unknown[]) {
  if (enabled) logger.info(args.map(String).join(' '))
}

function getBoundEmail(config: Config, session: Session, userId: string) {
  const candidates = [
    `${session.platform}:${userId}`,
    userId,
  ]
  return config.boundEmails.find(item => candidates.includes(item.userId))?.email
}

function getTokens(session: Session, config: Config, input: string) {
  return h.select(input, 'text, at').flatMap(element => {
    if (element.type === 'at') {
      const email = getBoundEmail(config, session, element.attrs.id)
      return email ? [`email:${email}`] : []
    }
    return element.attrs.content.split(/\s+/).filter(Boolean)
  })
}

export function apply(ctx: Context, config: Config) {
  const getRegistry = createRegistry(ctx, config, message => debugLog(config.debugLogging, message))
  ctx.command('插件市场搜索 <keyword:text>', '插件市场搜索')
    .action(async ({ session }, keyword) => {
      const tokens = getTokens(session, config, keyword || '')
      if (!tokens.length) return '请输入搜索关键词。'

      const queries = tokens.filter(Boolean)
      let sort = 'updated'
      const searchQueries = queries.filter(query => {
        if (query === 'sort:updated') {
          sort = 'updated'
          return false
        }
        if (query === 'sort:created') {
          sort = 'created'
          return false
        }
        if (query === 'sort:download') {
          sort = 'download'
          return false
        }
        if (query === 'sort:rating') {
          sort = 'rating'
          return false
        }
        return true
      })
      let regexes: RegExp[]
      try {
        // 搜索词默认直接作为正则表达式处理。
        regexes = searchQueries.map(query => new RegExp(query, 'i'))
      } catch {
        return '搜索关键词不是有效的正则表达式。'
      }

      try {
        debugLog(config.debugLogging, '开始请求插件市场索引')
        const index = await getRegistry()
        if (!ctx.scope.isActive) return
        const packages = searchRegistry(index, regexes)
        packages.sort((left, right) => {
          if (sort === 'created') return Date.parse(right.createdAt) - Date.parse(left.createdAt)
          if (sort === 'download') return right.downloads - left.downloads
          if (sort === 'rating') return right.rating - left.rating
          return right.publishTime - left.publishTime
        })
        debugLog(config.debugLogging, `搜索完成，命中 ${packages.length} 个插件`)

        return await screenshot(ctx, packages, config.colorTheme)
      } catch (error) {
        debugLog(config.debugLogging, '插件市场搜索失败', error)
        return `插件市场搜索失败：${getRequestError(error)}`
      }
    })
}
