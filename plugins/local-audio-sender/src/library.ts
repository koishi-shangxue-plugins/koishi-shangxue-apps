import type { Context } from 'koishi'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, extname } from 'node:path'

const audio = /\.(?:mp3|wav|ogg|opus|flac|m4a|amr|silk|aac|wma|aiff?|ape|ac3|alac|mka|mid|midi|weba|oga|caf|mpga|mp2|awb|slk)$/i

export function createAudioList(ctx: Context, recursive: boolean) {
  const cache = new Map<string, { expires: number, task: Promise<string[]> }>()
  let stopped = false
  ctx.on('dispose', () => {
    stopped = true
    cache.clear()
  })

  async function scan(directory: string, files: string[]) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      if (stopped) return
      const path = join(directory, item.name)
      if (item.isFile() && audio.test(item.name)) files.push(path)
      else if (recursive && item.isDirectory()) await scan(path, files)
    }
  }

  async function load(path: string) {
    const info = await stat(path)
    if (info.isDirectory()) {
      const files: string[] = []
      await scan(path, files)
      return files
    }
    if (!info.isFile()) return []
    if (extname(path).toLowerCase() !== '.txt') return [path]
    const list = await readFile(path, 'utf8')
    return list.split(/\r?\n/).map(line => line.trim()).filter(line => /^https?:\/\//i.test(line) || audio.test(line))
  }

  // 同一来源共享一次扫描，失败后允许立即重试。
  return (path: string): Promise<string[]> => {
    if (stopped) return Promise.resolve([])
    if (/^https?:\/\//i.test(path)) return Promise.resolve([path])
    const current = cache.get(path)
    if (current && current.expires > Date.now()) return current.task
    const task = load(path).catch(error => {
      if (cache.get(path)?.task === task) cache.delete(path)
      throw error
    })
    cache.set(path, { expires: Date.now() + 30000, task })
    return task
  }
}
