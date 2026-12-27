import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, writeFile, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';

interface ImageRecord {
  count: number;
  path: string;
  saved: boolean;
}

function validRecord(value: unknown): value is ImageRecord {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<ImageRecord>;
  return Number.isSafeInteger(item.count) && item.count >= 0
    && typeof item.saved === 'boolean' && typeof item.path === 'string';
}

function recordsObject(value: unknown): value is Record<string, ImageRecord> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.values(value).every(validRecord);
}

interface FileState {
  queue: Promise<void>;
  cache?: { stamp: string; data: Record<string, ImageRecord> };
  users: number;
}

// 同一记录文件共用队列和缓存，避免不同实例相互覆盖。
const states = new Map<string, FileState>();

// 手动覆盖时用同目录临时文件替换，下载或写入失败不会破坏旧图。
async function replaceFile(file: string, data: string | Buffer) {
  const temp = path.join(path.dirname(file), randomUUID() + '.tmp');
  try {
    await writeFile(temp, data, { flag: 'wx' });
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

export async function saveImage(directory: string, name: string, ext: string, buffer: Buffer, checkDuplicate: boolean) {
  await mkdir(directory, { recursive: true });
  const root = path.join(directory, name);
  if (checkDuplicate) return writeUnique(buffer, i => root + (i ? '(' + i + ')' : '') + ext);
  const target = root + ext;
  await replaceFile(target, buffer);
  return { target, index: 0 };
}

async function exists(file: string) {
  try {
    return (await stat(file)).isFile();
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function stampOf(file: string) {
  const info = await stat(file, { bigint: true });
  return [info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
}

async function writeUnique(buffer: Buffer, candidate: (index: number) => string) {
  for (let index = 0; ; index++) {
    const target = candidate(index);
    const file = await open(target, 'wx').catch((error: NodeJS.ErrnoException): undefined => {
      if (error.code !== 'EEXIST') throw error;
      return undefined;
    });
    if (!file) continue;
    try {
      await file.writeFile(buffer).finally(() => file.close());
      return { target, index };
    } catch (error) {
      await unlink(target).catch(() => {});
      throw error;
    }
  }
}

export class ImageRecords {
  private readonly state: FileState;
  private readonly key: string;
  private stopped = false;

  constructor(private file: string) {
    this.file = path.resolve(file);
    this.key = process.platform === 'win32' ? this.file.toLowerCase() : this.file;
    this.state = states.get(this.key) ?? { queue: Promise.resolve(), users: 0 };
    this.state.users++;
    states.set(this.key, this.state);
  }

  async dispose() {
    if (this.stopped) return;
    this.stopped = true;
    await this.state.queue;
    if (!--this.state.users) states.delete(this.key);
  }

  private async load(): Promise<Record<string, ImageRecord>> {
    try {
      // 索引被手动更新或删除时，不能再把旧缓存写回去。
      const stamp = await stampOf(this.file);
      if (this.state.cache?.stamp === stamp) return this.state.cache.data;
      const parsed: unknown = JSON.parse(await readFile(this.file, 'utf8'));
      if (!recordsObject(parsed)) throw new Error('哈希记录格式不正确');
      this.state.cache = { stamp, data: parsed };
      return parsed;
    } catch (error: unknown) {
      this.state.cache = undefined;
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await mkdir(path.dirname(this.file), { recursive: true });
      return {};
    }
  }

  // 下载可并行，计数与落盘按顺序执行，未达阈值时不写图片。
  observe(platform: string, channel: string, directory: string, name: string, buffer: Buffer, threshold: number) {
    if (this.stopped) return Promise.resolve(undefined);
    const hash = createHash('sha256').update(buffer).digest('hex');
    const key = JSON.stringify([platform, channel, path.resolve(directory), hash]);
    const task = this.state.queue.then(async () => {
      if (this.stopped) return;
      if (!buffer.length) throw new Error('下载的图片为空');
      const data = await this.load();
      const legacy = data[hash];
      // 旧格式没有群号，只继承能确认目录的已保存记录，旧计数仅迁移一次。
      const migrate = legacy && (!legacy.path || path.dirname(path.resolve(legacy.path)) === path.resolve(directory));
      const record = data[key] ?? (migrate ? legacy : { count: 0, path: '', saved: false });
      // 已保存的重复图只检查文件是否还在，避免每条消息都重写全部记录。
      const savedBefore = record.saved && record.path && await exists(record.path);
      if (savedBefore && !migrate) return;
      let target: string | undefined;
      if (!savedBefore && (record.saved || record.count + 1 >= threshold)) {
        await mkdir(directory, { recursive: true });
        const parsed = path.parse(name);
        const saved = await writeUnique(buffer, i => path.join(directory, parsed.name + (i ? '-' + i : '') + parsed.ext));
        target = saved.target;
        record.path = target;
        record.saved = true;
      }
      record.count++;
      data[key] = record;
      if (migrate) delete data[hash];
      try {
        await replaceFile(this.file, JSON.stringify(data, null, 2));
      } catch (error) {
        // 索引提交失败时撤销本次保存，下一条从已提交的记录恢复。
        this.state.cache = undefined;
        if (target) await unlink(target);
        throw error;
      }
      // 替换成功后即为已提交，此时读取元数据失败不能再删除已保存的图片。
      this.state.cache = undefined;
      const stamp = await stampOf(this.file).catch((): undefined => undefined);
      if (stamp) this.state.cache = { stamp, data };
      return target;
    });
    this.state.queue = task.then(() => {}, () => {});
    return task;
  }
}
