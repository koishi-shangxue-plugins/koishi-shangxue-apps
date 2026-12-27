import type { Context } from 'koishi'
import type { Config } from './index'
import { parseRegistry, type MarketPackage } from './search'
import { requestRegistry } from './request'

export function createRegistry(ctx: Context, config: Config, debug: (message: string) => void) {
  let registryCache: { items: MarketPackage[]; expiresAt: number } | null = null
  let registryTask: Promise<MarketPackage[]> | null = null

  const getRegistry = async () => {
    const now = Date.now()
    if (registryCache && registryCache.expiresAt > now) {
      debug('使用插件市场索引缓存')
      return registryCache.items
    }
    if (!registryTask) {
      debug('刷新插件市场索引缓存')
      registryTask = requestRegistry(ctx, config)
        .then(text => {
          if (!ctx.scope.isActive) return []
          const items = parseRegistry(text)
          registryCache = {
            items,
            expiresAt: Date.now() + config.cacheDuration * 60 * 1000,
          }
          return items
        })
        .finally(() => {
          registryTask = null
        })
    }
    return registryTask
  }

  ctx.on('dispose', () => {
    registryCache = null
    registryTask = null
  })

  return getRegistry
}
