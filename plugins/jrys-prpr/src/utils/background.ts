import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import type { Context } from 'koishi'
import type { Config } from '../types'
import { isHttpUrl } from './image'

const imageFile = /\.(?:jpe?g|png|gif|bmp|webp)$/i

async function readList(file: string, signal: AbortSignal) {
  const text = await readFile(file, { encoding: 'utf8', signal })
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
}

async function scan(file: string, signal: AbortSignal): Promise<string[]> {
  const info = await stat(file)
  signal.throwIfAborted()
  const items: string[] = []
  if (info.isDirectory()) {
    for (const entry of await readdir(file, { withFileTypes: true })) {
      signal.throwIfAborted()
      if (!entry.isFile()) continue
      const name = path.join(file, entry.name)
      if (imageFile.test(name)) items.push(pathToFileURL(name).href)
      else if (/\.txt$/i.test(name)) {
        for (const url of await readList(name, signal)) items.push(url)
      }
    }
  } else if (info.isFile()) {
    if (imageFile.test(file)) return [pathToFileURL(file).href]
    if (/\.txt$/i.test(file)) return readList(file, signal)
  }
  return items
}

type Source = { expires: number, task: Promise<string[]> }

export function createBackgroundPicker(ctx: Context, config: Config) {
  const sources = new Map<string, Source>()
  const controller = new AbortController()
  const { signal } = controller
  ctx.on('dispose', () => {
    controller.abort()
    sources.clear()
  })

  // 只缓存候选列表，不缓存随机结果。并发请求共享一次扫描。
  return async () => {
    signal.throwIfAborted()
    const raw = config.BackgroundURL[Math.floor(Math.random() * config.BackgroundURL.length)]?.trim()
    if (!raw) throw new Error('请先配置运势背景图来源')
    if (isHttpUrl(raw)) return raw
    const file = raw.startsWith('file:') ? fileURLToPath(raw) : path.resolve(raw)
    let entry = sources.get(file)
    if (!entry || entry.expires <= Date.now()) {
      const task = scan(file, signal).then(items => {
        if (!items.length) throw new Error('没有可用的背景图：' + file)
        const current = sources.get(file)
        if (current?.task === task) current.expires = Date.now() + 30000
        return items
      }).catch(error => {
        if (sources.get(file)?.task === task) sources.delete(file)
        throw error
      })
      entry = { expires: Infinity, task }
      sources.set(file, entry)
    }
    const items = await entry.task
    signal.throwIfAborted()
    return items[Math.floor(Math.random() * items.length)]
  }
}
