import { lstat, mkdir, readdir, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Config } from './index'
import type { Dialogue } from './types'

export interface CleanupLogger {
  debug: (message: string) => void
  info: (message: string) => void
  warn: (message: string) => void
}

interface Recycled {
  original: string
  recycled: string
  name: string
}

const upload = /^\d{13}-[a-f0-9]{12}\.(?:png|jpg|gif|webp|bmp)$/
const hour = 3600000

// 按上传文件名识别文本、HTML、文件 URL 和模板中的引用。动态表达式无法确定时保留图片。
function references(rows: Dialogue[]) {
  const names = new Set<string>()
  let uncertain = false
  for (const { answer } of rows) {
    if (typeof answer !== 'string') {
      uncertain = true
      continue
    }
    const decoded = answer.replace(/%([0-9a-f]{2})/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
    for (const match of decoded.matchAll(/\d{13}-[a-f0-9]{12}\.(?:png|jpg|gif|webp|bmp)/gi)) {
      names.add(match[0].toLowerCase())
    }
    const rest = answer
      .replace(/{{\s*session\.\w+\s*}}/g, '')
      .replace(/{{\s*h\.(?:image|img)\(\s*(?:"[^"\\]*"|'[^'\\]*')\s*\)\s*}}/g, '')
    if (rest.includes('{{')) uncertain = true
  }
  return { names, uncertain }
}

async function directory(path: string) {
  const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  return !!stat && stat.isDirectory() && !stat.isSymbolicLink()
}

export class ImageCleanup {
  private recycled = new Set<Recycled>()

  constructor(
    private baseDir: string,
    private config: Config,
    private logs: CleanupLogger,
    private stopped: () => boolean,
  ) {}

  async collect(rows: Dialogue[]) {
    if (!this.config.cleanupImages || this.stopped()) return
    const { names, uncertain } = references(rows)
    if (uncertain) this.logs.debug('存在动态引用，本次暂停清理并尝试恢复回收图片。')
    try {
      // 仅检查本插件生成的两级目录，跳过链接和其他文件。
      let root = this.baseDir
      for (const name of ['data', 'dialogue-webui', '对话']) {
        root = join(root, name)
        if (!await directory(root)) return
      }
      for (const folder of await readdir(root, { withFileTypes: true })) {
        if (this.stopped()) return
        if (!folder.isDirectory() || folder.isSymbolicLink()) continue
        const group = join(root, folder.name)
        for (const id of await readdir(group, { withFileTypes: true })) {
          if (this.stopped()) return
          if (!id.isDirectory() || id.isSymbolicLink() || !/^\d+$/.test(id.name)) continue
          await this.scan(join(group, id.name), names, uncertain)
        }
      }
    } catch (error) {
      this.logs.warn('图片回收已停止：' + String(error))
    }
  }

  private async scan(path: string, names: Set<string>, uncertain: boolean) {
    const now = Date.now()
    const bin = join(path, '.recycle')
    const expires = now - Math.max(1, this.config.recycleDays ?? 7) * 24 * hour
    if (await directory(bin)) {
      for (const file of await readdir(bin, { withFileTypes: true })) {
        if (this.stopped()) return
        if (!file.isFile() || !/^\d{13}_/.test(file.name)) continue
        const name = file.name.slice(14)
        if (!upload.test(name)) continue
        const item = { original: join(path, name), recycled: join(bin, file.name), name }
        this.recycled.add(item)
        if (names.has(name) || uncertain) await this.restore(item)
        else if (!uncertain && Number(file.name.slice(0, 13)) <= expires) {
          await unlink(item.recycled)
          this.recycled.delete(item)
          this.logs.debug('清理过期回收图片 ' + name)
        }
      }
    }
    if (uncertain) return
    const before = now - Math.max(1, this.config.imageGraceHours ?? 24) * hour
    for (const file of await readdir(path, { withFileTypes: true })) {
      if (this.stopped()) return
      const name = file.name
      if (!file.isFile() || !upload.test(name) || names.has(name)) continue
      const original = join(path, name)
      const stat = await lstat(original)
      if (!stat.isFile() || stat.mtimeMs > before || Number(name.slice(0, 13)) > before) continue
      await mkdir(bin, { recursive: true })
      if (!await directory(bin) || this.stopped()) return
      const recycled = join(bin, now + '_' + name)
      await rename(original, recycled)
      this.recycled.add({ original, recycled, name })
      this.logs.debug('移入回收目录 ' + name)
    }
  }

  // 编辑后重新引用时，优先恢复原文件，避免覆盖同名文件。
  async restoreReferenced(rows: Dialogue[]) {
    if (!this.recycled.size) return
    const { names, uncertain } = references(rows)
    for (const item of this.recycled) {
      if (this.stopped()) return
      if (names.has(item.name) || uncertain) await this.restore(item)
    }
  }

  private async restore(item: Recycled) {
    try {
      if (!await directory(dirname(item.recycled))) return
      if (!(await lstat(item.recycled)).isFile()) return
      try {
        await lstat(item.original)
        return
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      if (this.stopped()) return
      await rename(item.recycled, item.original)
      this.recycled.delete(item)
      this.logs.debug('已恢复图片 ' + item.name)
    } catch (error) {
      this.logs.warn('恢复图片失败：' + String(error))
    }
  }
}
