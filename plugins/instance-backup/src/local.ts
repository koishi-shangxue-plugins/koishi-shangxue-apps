import { promises as fs } from 'node:fs'
import path from 'node:path'

import type { Context } from 'koishi'

import { checkedPath, checkParents, contains, missing, withSnapshot, type Snapshot } from './snapshot'
import { copyChecked, isCompanion } from './copy'
import type { Config } from './config'
import type { PluginLogger } from './logger'

export interface LocalBackupResult {
  backupDir: string
  files: string[]
  skipped: string[]
}

// 选择目录备份时，默认跳过常见的冗余目录和文件
const IGNORED_DIRECTORY_NAMES = new Set([
  'node_modules',
  'bower_components',
  '.git',
  '.svn',
  '.hg',
  '.cache',
  '.next',
  '.nuxt',
  '.output',
  '.turbo',
  '.vite',
  '.vercel',
  'dist',
  'build',
  'coverage',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.venv',
  'venv',
  '.tox',
  '.eggs',
  'logs',
  'log',
  'tmp',
  'temp',
  '.tmp',
  '.idea',
  '.vscode',
])

const IGNORED_FILE_NAMES = new Set([
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
  'npm-debug.log',
  'yarn-error.log',
])

export function resolveStoragePath(baseDir: string, input: string): string {
  return path.resolve(baseDir, input)
}

export function resolveSourcePath(baseDir: string, relativePath: string): string {
  return checkedPath(baseDir, relativePath)
}

export function resolveBackupDirectory(baseDir: string, config: Config): string {
  const storage = resolveStoragePath(baseDir, config.areapath)
  const output = checkedPath(storage, config.ParentFolderName)
  if (path.dirname(output) !== storage || contains(output, baseDir)) {
    throw new Error('固定备份目录必须是存储目录下的独立子目录')
  }
  return output
}

export async function prepareBackupDirectory(baseDir: string, config: Config) {
  const output = resolveBackupDirectory(baseDir, config)
  await fs.mkdir(path.dirname(output), { recursive: true })
  await checkParents(path.dirname(output), output)
  try {
    const git = await fs.lstat(path.join(output, '.git'))
    if (!git.isDirectory()) throw new Error('不能将链接仓库作为备份目录')
  } catch (error) {
    if (!missing(error)) throw error
  }
  const folder = path.join(await fs.realpath(path.dirname(output)), path.basename(output))
  if (contains(folder, await fs.realpath(baseDir))) throw new Error('备份目录与实例根目录冲突')
  await fs.mkdir(output, { recursive: true })
  return output
}

interface CopyOptions {
  storage: string
  backupDir: string
  signal?: AbortSignal
  plan: Snapshot
}

async function copyEntry(source: string, target: string, options: CopyOptions): Promise<boolean> {
  options.signal?.throwIfAborted()
  const name = path.basename(source)
  if (await isCompanion(source)) return false
  const stat = await fs.lstat(source)
  const relative = path.relative(options.plan.next, target)
  // 不跟随软链接或目录联接，避免递归复制及越界。
  if (stat.isSymbolicLink() || name.toLowerCase() === '.git') return false
  const reserved = '.' + path.basename(options.backupDir)
  if (path.dirname(source) === options.storage && (name === reserved + '.paths.json' || name.startsWith(reserved + '.stage-'))) {
    return false
  }
  if (stat.isDirectory()) {
    if (IGNORED_DIRECTORY_NAMES.has(name)) return false
    if (contains(options.backupDir, source)) return false
    await fs.mkdir(target, { recursive: true })
    options.plan.directories.add(relative)
    for (const entry of await fs.readdir(source)) {
      const child = path.join(source, entry)
      if (!path.relative(child, options.storage)) continue
      await copyEntry(child, path.join(target, entry), options)
    }
    return true
  }
  if (!stat.isFile() || IGNORED_FILE_NAMES.has(name)) return false
  await fs.mkdir(path.dirname(target), { recursive: true })
  if (options.plan.files.has(relative)) return true
  if (await copyChecked(source, target, options.signal)) options.plan.databases.add(relative)
  options.plan.files.add(relative)
  return true
}

export async function createLocalBackup(
  ctx: Context,
  config: Config,
  logger: PluginLogger,
  signal?: AbortSignal,
): Promise<LocalBackupResult> {
  const backupDir = await prepareBackupDirectory(ctx.baseDir, config)
  const storage = await fs.realpath(path.dirname(backupDir))
  const base = await fs.realpath(ctx.baseDir)
  const files: string[] = []
  const skipped: string[] = []
  await withSnapshot(backupDir, logger, async plan => {
    const options = { storage, backupDir: await fs.realpath(backupDir), signal, plan }
    // 优先遍历父目录，避免重复备份嵌套配置。
    for (const item of [...config.backupList].sort((a, b) => a.length - b.length)) {
      signal?.throwIfAborted()
      const relative = path.relative(ctx.baseDir, resolveSourcePath(ctx.baseDir, item))
      const source = path.join(base, relative)
      await checkParents(base, source)
      try {
        await fs.lstat(source)
      } catch (error) {
        if (!config.skip_nonexistent_films || !missing(error)) throw error
        skipped.push(item)
        continue
      }

      if (contains(options.backupDir, source)) {
        skipped.push(item)
        continue
      }
      if (files.some(file => contains(path.join(base, file), source))) continue
      if (await copyEntry(source, path.join(plan.next, relative), options)) {
        files.push(relative)
        logger.debug('已暂存', relative)
      } else {
        skipped.push(item)
      }
    }
    return files
  }, signal, config.directoryMode === 'mirror')
  return { backupDir, files, skipped }
}
