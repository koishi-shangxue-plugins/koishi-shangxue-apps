import type { Context } from 'koishi';

// 每个实例只跟踪尚未完成的请求和重试等待，卸载时主动结束。
export class Requests {
  private active = new Set<AbortController>();
  private waiting = new Set<() => void>();
  private stopped = false;

  constructor(private ctx: Context, private timeout: number) {}

  get disposed() {
    return this.stopped;
  }

  check() {
    if (this.stopped) throw new Error('插件已停用');
  }

  async get(url: string) {
    this.check();
    const controller = new AbortController();
    this.active.add(controller);
    try {
      const data = await this.ctx.http.get(url, {
        timeout: this.timeout,
        responseType: 'text',
        signal: controller.signal,
      });
      this.check();
      return data;
    } finally {
      this.active.delete(controller);
    }
  }

  wait(delay: number) {
    this.check();
    return new Promise<void>((resolve, reject) => {
      const cancel = () => {
        clear();
        reject(new Error('插件已停用'));
      };
      const clear = this.ctx.setTimeout(() => {
        this.waiting.delete(cancel);
        resolve();
      }, delay);
      this.waiting.add(cancel);
    });
  }

  dispose() {
    this.stopped = true;
    for (const controller of this.active) controller.abort();
    for (const cancel of this.waiting) cancel();
    this.waiting.clear();
  }
}
