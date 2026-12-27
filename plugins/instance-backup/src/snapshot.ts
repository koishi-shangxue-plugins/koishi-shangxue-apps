import { promises as fs } from 'node:fs'
import path from 'node:path'

import type { PluginLogger } from './logger'

export function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}

export function contains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

// 只管理曾由本插件备份的路径，不替换仓库元数据和无关文件。
export function checkedPath(root: string, relative: string): string {
  const target = path.resolve(root, relative)
  const parts = path.relative(root, target).split(path.sep)
  if (!parts[0] || !contains(root, target) || parts.some(part => part.toLowerCase() === '.git')) {
    throw new Error('无效的备份路径：' + relative)
  }
  return target
}

export async function checkParents(root: string, target: string) {
  let current = root
  for (const part of path.relative(root, target).split(path.sep)) {
    current = path.join(current, part)
    try {
      if ((await fs.lstat(current)).isSymbolicLink()) throw new Error('备份路径包含链接：' + current)
    } catch (error) {
      if (missing(error)) return
      throw error
    }
  }
}

async function moveIfPresent(from: string, to: string) {
  try {
    await fs.lstat(from)
  } catch (error) {
    if (missing(error)) return false
    throw error
  }
  await fs.mkdir(path.dirname(to), { recursive: true })
  await fs.rename(from, to)
  return true
}

export async function withSnapshot(
  backupDir: string,
  logger: PluginLogger,
  stage: (directory: string) => Promise<string[]>,
  signal?: AbortSignal,
) {
  const parent = path.dirname(backupDir)
  const prefix = '.' + path.basename(backupDir)
  const manifest = path.join(parent, prefix + '.paths.json')
  const temp = await fs.mkdtemp(path.join(parent, prefix + '.stage-'))
  const next = path.join(temp, 'next')
  const moves: [string, string][] = []
  let keep = false

  async function swap(target: string, incoming: string, required = true) {
    const saved = path.join(temp, 'previous-' + moves.length)
    if (await moveIfPresent(target, saved)) moves.push([saved, target])
    if (await moveIfPresent(incoming, target)) moves.push([target, incoming])
    else if (required) throw new Error('暂存目录缺少文件：' + incoming)
  }

  try {
    let previous: string[] = []
    try {
      previous = JSON.parse(await fs.readFile(manifest, 'utf8'))
      if (!Array.isArray(previous)) throw new Error('备份路径索引格式无效')
    } catch (error) {
      if (!missing(error)) throw error
    }
    await fs.mkdir(next)
    const files = await stage(next)
    if (!files.length) throw new Error('未找到可备份的内容，保留上次快照')
    const index = path.join(temp, 'paths.json')
    await fs.writeFile(index, JSON.stringify(files))
    const paths = [...new Set([...previous, ...files])].sort((a, b) => a.length - b.length)
    const roots: string[] = []
    for (const item of paths) {
      const target = checkedPath(backupDir, item)
      if (roots.some(root => contains(root, target))) continue
      await checkParents(backupDir, target)
      roots.push(target)
    }

    // 切换前允许取消，开始切换后必须完成或逆序回滚。
    signal?.throwIfAborted()
    for (const target of roots) {
      const required = files.some(file => contains(target, path.join(backupDir, file)))
      await swap(target, path.join(next, path.relative(backupDir, target)), required)
    }
    await swap(manifest, index)
  } catch (error) {
    for (const [from, to] of moves.reverse()) {
      try {
        await fs.rename(from, to)
      } catch (reason) {
        keep = true
        logger.error('还原失败，已保留恢复目录', temp, reason)
      }
    }
    throw error
  } finally {
    if (!keep && path.dirname(temp) === parent && path.basename(temp).startsWith(prefix + '.stage-')) {
      await fs.rm(temp, { recursive: true, force: true }).catch(error => logger.warn('清理暂存目录失败', temp, error))
    }
  }
}
