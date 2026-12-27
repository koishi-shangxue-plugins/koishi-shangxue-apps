import { promises as fs } from 'node:fs'

import { missing } from './snapshot'

const signature = Buffer.from('SQLite format 3\0')
const companionSuffix = /-(?:wal|shm|journal)$/

async function isSqlite(file: string) {
  const fd = await fs.open(file, 'r')
  try {
    const header = Buffer.alloc(signature.length)
    const { bytesRead } = await fd.read(header, 0, header.length, 0)
    return bytesRead === header.length && header.equals(signature)
  } finally {
    await fd.close()
  }
}

// SQLite 在线备份已包含提交到 WAL 的变更，不再单独复制临时日志。
export async function isCompanion(file: string) {
  if (!companionSuffix.test(file)) return false
  const main = file.replace(companionSuffix, '')
  try {
    return (await fs.lstat(main)).isFile() && await isSqlite(main)
  } catch (error) {
    if (missing(error)) return false
    throw error
  }
}

export const sqliteRequirement = 'SQLite 在线备份需要 Node.js 22.16+（22.x）或 23.8+，并启用 node:sqlite'

export function getSqlite() {
  try {
    const sqlite = process.getBuiltinModule?.('node:sqlite')
    if (typeof sqlite?.DatabaseSync === 'function' && typeof sqlite.backup === 'function') return sqlite
  } catch {
    // 部分运行环境禁用内置 SQLite，普通文件仍可备份。
  }
}

async function copySqlite(source: string, target: string, signal?: AbortSignal) {
  const sqlite = getSqlite()
  if (!sqlite) throw new Error(sqliteRequirement)
  const db = new sqlite.DatabaseSync(source, { readOnly: true })
  try {
    await sqlite.backup(db, target, {
      rate: 256,
      progress: () => signal?.throwIfAborted(),
    })
  } finally {
    db.close()
  }
  signal?.throwIfAborted()
  // 仅对暂存副本切换日志模式，确保恢复时单个文件可用。
  const copy = new sqlite.DatabaseSync(target)
  try {
    copy.exec('PRAGMA journal_mode=DELETE')
    const results = copy.prepare('PRAGMA quick_check').all()
    if (results.length !== 1 || results[0].quick_check !== 'ok') {
      throw new Error('SQLite 备份完整性校验失败：' + source)
    }
  } finally {
    copy.close()
  }
}

export async function copyChecked(source: string, target: string, signal?: AbortSignal) {
  const before = await fs.stat(source)
  if (before.size >= signature.length && await isSqlite(source)) {
    await copySqlite(source, target, signal)
    return true
  }
  await fs.copyFile(source, target)
  const [after, saved] = await Promise.all([fs.stat(source), fs.stat(target)])
  if (before.size !== saved.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
    throw new Error('备份期间文件发生变化或副本大小不一致：' + source)
  }
  return false
}
