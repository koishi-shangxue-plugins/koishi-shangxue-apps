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

export interface Snapshot {
  next: string
  directories: Set<string>
  files: Set<string>
  databases: Set<string>
}

async function inspect(target: string) {
  try {
    return await fs.lstat(target)
  } catch (error) {
    if (!missing(error)) throw error
  }
}

async function readManifest(manifest: string, root: string): Promise<string[]> {
  const info = await inspect(manifest)
  if (!info) return []
  if (!info.isFile()) throw new Error('快照清单必须是普通文件')
  const data = JSON.parse(await fs.readFile(manifest, 'utf8'))
  // 旧清单的目录不代表目录中每个文件都由插件管理。
  const files: unknown = Array.isArray(data) ? data : data?.version === 2 ? data.files : undefined
  if (!Array.isArray(files) || !files.every(file => typeof file === 'string')) throw new Error('备份路径索引格式无效')
  return files.map(file => path.relative(root, checkedPath(root, file)))
}

async function checkMirror(directory: string) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (entry.name.toLowerCase() === '.git') throw new Error('镜像目标中含有独立的 Git 仓库：' + directory)
    if (entry.isDirectory() && !entry.isSymbolicLink()) await checkMirror(path.join(directory, entry.name))
  }
}

export async function withSnapshot(
  backupDir: string,
  logger: PluginLogger,
  stage: (plan: Snapshot) => Promise<string[]>,
  signal?: AbortSignal,
  mirror = false,
) {
  const parent = path.dirname(backupDir)
  const prefix = '.' + path.basename(backupDir)
  const manifest = path.join(parent, prefix + '.paths.json')
  const temp = await fs.mkdtemp(path.join(parent, prefix + '.stage-'))
  const next = path.join(temp, 'next')
  const plan: Snapshot = { next, files: new Set(), directories: new Set(), databases: new Set() }
  const undo: Array<() => Promise<void>> = []
  let keep = false

  async function move(from: string, to: string) {
    await fs.rename(from, to)
    undo.push(() => fs.rename(to, from))
  }

  async function saveOld(target: string) {
    await move(target, path.join(temp, 'previous-' + undo.length))
  }

  async function ensureDirectory(dir: string) {
    if (dir === backupDir || (await inspect(dir))?.isDirectory()) return
    await ensureDirectory(path.dirname(dir))
    await fs.mkdir(dir)
    undo.push(() => fs.rmdir(dir))
  }

  try {
    const previous = new Set(await readManifest(manifest, backupDir))
    await fs.mkdir(next)
    const selected = await stage(plan)
    if (!selected.length) throw new Error('未找到可备份的内容，保留上次快照')
    const index = path.join(temp, 'paths.json')
    await fs.writeFile(index, JSON.stringify({ version: 2, files: [...plan.files] }))

    const roots: string[] = []
    if (mirror) {
      for (const item of selected.sort((a, b) => a.length - b.length)) {
        if (plan.directories.has(item) && !roots.some(root => contains(root, item))) roots.push(item)
      }
    }
    const inMirror = (file: string) => roots.some(root => contains(root, file))
    const writes = [...roots, ...[...plan.files].filter(file => !inMirror(file))]
    const obsolete: string[] = []
    for (const file of previous) {
      if (plan.files.has(file) || inMirror(file)) continue
      const target = checkedPath(backupDir, file)
      await checkParents(backupDir, target)
      if ((await inspect(target))?.isFile()) obsolete.push(target)
    }

    // 不让旧日志与新数据库混用，也不直接删除来源不明的文件。
    for (const database of plan.databases) {
      if (inMirror(database)) continue
      const target = checkedPath(backupDir, database)
      await checkParents(backupDir, target)
      for (const suffix of ['-wal', '-shm', '-journal']) {
        if (!previous.has(database + suffix) && await inspect(target + suffix)) {
          throw new Error('备份目录存在未登记的 SQLite 日志，请移走后重试：' + target + suffix)
        }
      }
    }

    for (const item of writes) {
      const target = checkedPath(backupDir, item)
      await checkParents(backupDir, target)
      const existing = await inspect(target)
      if (existing?.isDirectory()) {
        if (!plan.directories.has(item)) throw new Error('备份文件与现有目录冲突：' + target)
        await checkMirror(target)
      }
    }

    // 切换前允许取消，开始切换后必须完成或逆序回滚。
    signal?.throwIfAborted()
    for (const target of obsolete) await saveOld(target)
    if (!mirror) {
      for (const dir of plan.directories) {
        const target = checkedPath(backupDir, dir)
        await checkParents(backupDir, target)
        await ensureDirectory(target)
      }
    }
    for (const item of writes) {
      const target = checkedPath(backupDir, item)
      await ensureDirectory(path.dirname(target))
      if (await inspect(target)) await saveOld(target)
      await move(path.join(next, item), target)
    }
    if (await inspect(manifest)) await saveOld(manifest)
    await move(index, manifest)
  } catch (error) {
    for (const revert of undo.reverse()) {
      try {
        await revert()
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
