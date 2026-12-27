import type { Context } from 'koishi';
import { unlink } from 'node:fs/promises';
import path from 'node:path';

type Source = { expires: number; task: Promise<string[]> };
type Waiter = (allowed: boolean) => void;

// 同一 Koishi 实例的多个指令、插件配置共享只读索引，不共享临时文件。
class SourceCache {
  users = 0;
  private entries = new Map<string, Source>();
  private loading = new Set<Promise<string[]>>();
  private readonly controller = new AbortController();

  read(source: string, recursive: boolean, load: (signal: AbortSignal) => Promise<string[]>) {
    const absolute = path.resolve(source);
    const key = Number(recursive) + ':' + (process.platform === 'win32' ? absolute.toLowerCase() : absolute);
    const current = this.entries.get(key);
    if (current && current.expires > Date.now()) return current.task;
    this.entries.delete(key);
    if (this.entries.size >= 128) {
      const oldest = this.entries.keys().next().value;
      this.entries.delete(oldest);
    }
    const task = load(this.controller.signal).then(files => {
      const source = this.entries.get(key);
      if (source?.task === task) source.expires = Date.now() + 30000;
      return files;
    }, error => {
      if (this.entries.get(key)?.task === task) this.entries.delete(key);
      throw error;
    }).finally(() => this.loading.delete(task));
    this.loading.add(task);
    this.entries.set(key, { expires: Infinity, task });
    return task;
  }

  async close() {
    this.controller.abort();
    this.entries.clear();
    // 被索引淘汰的目录也可能仍在扫描。
    await Promise.allSettled(this.loading);
  }

  sweep() {
    const now = Date.now();
    for (const [key, source] of this.entries) {
      if (source.expires <= now) this.entries.delete(key);
    }
  }
}

const shared = new WeakMap<Context, SourceCache>();
const instances = new WeakMap<Context, Resources>();

class Resources {
  private active = new Set<Promise<unknown>>();
  private waiting: Waiter[] = [];
  private controller = new AbortController();
  private temporary = new Set<string>();
  private slots = 0;
  disposed = false;

  constructor(
    private ctx: Context,
    private sources: SourceCache,
    private limit: number,
    private report: (message: string) => void,
  ) {}

  read(source: string, recursive: boolean, load: (signal: AbortSignal) => Promise<string[]>) {
    return this.disposed ? Promise.resolve<string[]>([]) : this.sources.read(source, recursive, load);
  }

  // 排队时不发起 HTTP 请求，释放名额后直接交给下一位。
  async download<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
    if (this.disposed) return null;
    if (this.slots < this.limit) {
      this.slots++;
    } else {
      if (this.waiting.length >= 64) throw new Error('表情包下载队列已满');
      const allowed = await new Promise<boolean>(resolve => this.waiting.push(resolve));
      if (!allowed || this.disposed) return null;
    }
    const task = Promise.resolve().then(() => {
      this.controller.signal.throwIfAborted();
      return run(this.controller.signal);
    });
    this.active.add(task);
    try {
      return await task;
    } finally {
      this.active.delete(task);
      const next = this.waiting.shift();
      if (next) next(true);
      else this.slots--;
    }
  }

  async remove(file: string) {
    try {
      await unlink(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.report(`清理临时图片失败：${error}`);
        return;
      }
    }
    this.temporary.delete(file);
  }

  track(file: string, seconds: number) {
    this.temporary.add(file);
    this.ctx.setTimeout(async () => {
      const removal = this.remove(file);
      this.active.add(removal);
      try {
        await removal;
      } finally {
        this.active.delete(removal);
      }
    }, Math.max(0, seconds) * 1000);
  }

  async dispose() {
    this.disposed = true;
    this.controller.abort();
    for (const resume of this.waiting.splice(0)) resume(false);
    await Promise.allSettled(this.active);
    await Promise.allSettled([...this.temporary].map(file => this.remove(file)));
    this.temporary.clear();
  }
}

export function registerResources(ctx: Context, limit: number, report: (message: string) => void) {
  const root = ctx.root;
  const cache = shared.get(root) ?? new SourceCache();
  shared.set(root, cache);
  cache.users++;
  const instance = new Resources(ctx, cache, Math.max(1, Math.min(16, Math.floor(limit) || 4)), report);
  instances.set(ctx, instance);
  ctx.setInterval(() => cache.sweep(), 30000);
  ctx.on('dispose', () => {
    instances.delete(ctx);
    const cleanup = instance.dispose();
    if (--cache.users === 0) {
      shared.delete(root);
      return Promise.all([cleanup, cache.close()]).then(() => {});
    }
    return cleanup;
  });
  return instance;
}

export function resourcesFor(ctx: Context) {
  const instance = instances.get(ctx);
  if (!instance) throw new Error('表情包资源尚未就绪');
  return instance;
}
