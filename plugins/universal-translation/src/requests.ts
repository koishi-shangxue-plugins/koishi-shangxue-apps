import type { Context } from 'koishi'

type Endpoint = { url: string; parse: (response: unknown) => string | undefined }

export function createRequests(ctx: Context, debug: (message: string) => void) {
  const controllers = new Set<AbortController>()
  let stopped = false
  const pending = new Map<string, Promise<string>>()
  const cache = new Map<string, { text: string; expires: number }>()
  ctx.on('dispose', () => {
    stopped = true
    for (const controller of controllers) controller.abort()
    controllers.clear()
    pending.clear()
    cache.clear()
  })

  async function request(key: string, endpoints: Endpoint[]) {
    for (const { url, parse } of endpoints) {
      if (stopped) break
      const controller = new AbortController()
      controllers.add(controller)
      try {
        const data = await ctx.http.get<unknown>(url, { timeout: 5000, signal: controller.signal })
        if (stopped) break
        const text = parse(data)
        if (text?.trim()) {
          // 只缓存短文本的有效结果，避免长期保留用户输入
          if (key.length <= 4096 && text.length <= 8192) {
            if (cache.size >= 128) cache.delete(cache.keys().next().value)
            cache.set(key, { text, expires: Date.now() + 60000 })
          }
          return text
        }
      } catch {
        if (!stopped) debug(`翻译接口 ${new URL(url).hostname} 请求失败`)
      } finally {
        controllers.delete(controller)
      }
    }
    return ''
  }

  ctx.setInterval(() => {
    const now = Date.now()
    for (const [key, entry] of cache) if (entry.expires <= now) cache.delete(key)
  }, 60000)

  return (key: string, endpoints: Endpoint[]): Promise<string> => {
    if (stopped) return Promise.resolve('')
    const hit = cache.get(key)
    if (hit?.expires > Date.now()) return Promise.resolve(hit.text)
    cache.delete(key)
    const active = pending.get(key)
    if (active) return active
    if (pending.size >= 32) return Promise.resolve('')
    const task = request(key, endpoints).finally(() => pending.delete(key))
    pending.set(key, task)
    return task
  }
}
