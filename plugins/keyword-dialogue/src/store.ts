import { stat, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { KeywordData } from './index';

// 常见群号沿用原路径，保留名称和路径分隔符不参与文件名拼接。
export function channelName(id: string): string {
  if (id && !/^(?:global|\.{1,2}|~.*)$/i.test(id) && !/[\\/:*?"<>|\x00-\x1f]/.test(id)) return id;
  return '~' + Buffer.from(id || '').toString('hex');
}

export class KeywordStore {
  private cache = new Map<string, { stamp: string, data: KeywordData }>();
  private writes = new Map<string, Promise<void>>();
  private patterns = new Map<string, RegExp | null>();
  private controller = new AbortController();

  get signal() { return this.controller.signal; }
  get disposed() { return this.signal.aborted; }

  dispose() {
    this.controller.abort();
    this.cache.clear();
    this.patterns.clear();
    return Promise.all(this.writes.values()).then(() => {});
  }

  pattern(source: string) {
    if (!this.patterns.has(source)) {
      if (this.patterns.size >= 2048) this.patterns.clear();
      try { this.patterns.set(source, new RegExp(source)); }
      catch { this.patterns.set(source, null); }
    }
    return this.patterns.get(source);
  }

  async read(file: string, fresh = false): Promise<KeywordData> {
    try {
      const info = await stat(file);
      const stamp = [info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':');
      const hit = this.cache.get(file);
      if (!fresh && hit?.stamp === stamp) return hit.data;
      const parsed = JSON.parse(await readFile(file, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('关键词数据格式不正确');
      const data: KeywordData = Object.assign(Object.create(null), parsed);
      if (!fresh && !this.disposed) {
        if (this.cache.size >= 256) this.cache.delete(this.cache.keys().next().value);
        this.cache.set(file, { stamp, data });
      }
      return data;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      this.cache.delete(file);
      return Object.create(null);
    }
  }

  // 等待用户输入期间不锁文件，提交时只合并目标关键词。
  update(file: string, edit: (data: KeywordData) => boolean) {
    const task = (this.writes.get(file) ?? Promise.resolve()).then(async () => {
      if (this.disposed) return false;
      const data = await this.read(file, true);
      if (this.disposed || !edit(data)) return false;
      const temp = file + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temp, JSON.stringify(data, null, 2), 'utf8');
        await rename(temp, file);
        this.cache.delete(file);
        return true;
      } finally {
        await unlink(temp).catch(() => {});
      }
    });
    const done = task.then(() => {}, () => {});
    this.writes.set(file, done);
    return task.finally(() => {
      if (this.writes.get(file) === done) this.writes.delete(file);
    });
  }
}
