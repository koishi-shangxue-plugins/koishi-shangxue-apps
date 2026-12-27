import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';

interface ImageRecord {
  count: number;
  path: string;
  saved: boolean;
}

interface FileState {
  queue: Promise<void>;
  data?: Record<string, ImageRecord>;
  users: number;
}

// 同一记录文件共用队列和缓存，避免不同实例相互覆盖。
const states = new Map<string, FileState>();

export async function writeUnique(buffer: Buffer, candidate: (index: number) => string) {
  for (let index = 0; ; index++) {
    const target = candidate(index);
    const file = await open(target, 'wx').catch((error: NodeJS.ErrnoException) => {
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
  private stopped = false;

  constructor(private file: string) {
    this.file = path.resolve(file);
    this.state = states.get(this.file) ?? { queue: Promise.resolve(), users: 0 };
    this.state.users++;
    states.set(this.file, this.state);
  }

  async dispose() {
    if (this.stopped) return;
    this.stopped = true;
    await this.state.queue;
    if (!--this.state.users) states.delete(this.file);
  }

  private async load(): Promise<Record<string, ImageRecord>> {
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('哈希记录格式不正确');
      return parsed;
    } catch (error) {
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
      const data = this.state.data ??= await this.load();
      const legacy = data[hash];
      // 旧格式没有群号，只继承能确认目录的已保存记录，旧计数仅迁移一次。
      const migrate = legacy && (!legacy.path || path.dirname(path.resolve(legacy.path)) === path.resolve(directory));
      const record = data[key] ?? (migrate ? legacy : { count: 0, path: '', saved: false });
      let target: string | undefined;
      if (!record.saved && record.count + 1 >= threshold) {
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
      const temp = this.file + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temp, JSON.stringify(data, null, 2));
        await rename(temp, this.file);
      } catch (error) {
        // 索引提交失败时撤销本次保存，下一条从已提交的记录恢复。
        this.state.data = undefined;
        await unlink(temp).catch(() => {});
        if (target) await unlink(target);
        throw error;
      }
      return target;
    });
    this.state.queue = task.then(() => {}, () => {});
    return task;
  }
}
