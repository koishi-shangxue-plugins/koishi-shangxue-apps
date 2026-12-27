import { unlink } from 'node:fs/promises';
import type { Context } from 'koishi';

class Resources {
  private cache = new Map<string, { expires: number, task: Promise<string[]> }>();
  temporary = new Set<string>();
  disposed = false;

  // 同一来源的并发请求只扫描一次，短期缓存允许外部更新表情包。
  read(key: string, load: () => Promise<string[]>) {
    const current = this.cache.get(key);
    if (current && current.expires > Date.now()) return current.task;
    if (this.cache.size >= 128) this.cache.delete(this.cache.keys().next().value);
    const task = load().catch(error => {
      if (this.cache.get(key)?.task === task) this.cache.delete(key);
      throw error;
    });
    this.cache.set(key, { expires: Date.now() + 30000, task });
    return task;
  }

  async dispose() {
    this.disposed = true;
    this.cache.clear();
    await Promise.allSettled([...this.temporary].map(file => unlink(file)));
    this.temporary.clear();
  }
}

const instances = new WeakMap<Context, Resources>();
export function resourcesFor(ctx: Context) {
  let instance = instances.get(ctx);
  if (!instance) {
    instance = new Resources();
    instances.set(ctx, instance);
    ctx.on('dispose', () => instance.dispose());
  }
  return instance;
}
