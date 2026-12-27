import type { Context } from 'koishi';
import type { Config } from './index';

const endpoint = 'https://bigjpg.com/api/task/';

export interface TaskResult {
  status: string;
  url?: string;
}

type Submission = { taskId: string; keyIndex: number } | { error: string };

export class BigJpgClient {
  private readonly keys: string[];
  private readonly cooldown = new Map<number, number>();
  private readonly requests = new Set<AbortController>();
  private stopped = false;

  constructor(private ctx: Context, private config: Config, private debug: (message: string) => void) {
    this.keys = [...new Set(config.apiKeys.map(key => key.trim()).filter(Boolean))];
  }

  dispose() {
    this.stopped = true;
    for (const request of this.requests) request.abort();
    this.requests.clear();
    this.cooldown.clear();
  }

  private available(index: number) {
    return !this.stopped && (this.cooldown.get(index) ?? 0) <= Date.now();
  }

  // 超时覆盖连接和响应正文读取，避免一次挂起阻塞全部后续轮询。
  private async request(index: number, path: string, body?: string) {
    const controller = new AbortController();
    this.requests.add(controller);
    const cancel = this.ctx.setTimeout(() => controller.abort(), this.config.timeout * 1000);
    try {
      const response = await fetch(endpoint + path, {
        signal: controller.signal,
        headers: { 'X-API-KEY': this.keys[index], 'Content-Type': 'application/json' },
        method: body ? 'POST' : 'GET',
        body,
      });
      if ([401, 403, 429].includes(response.status)) {
        this.cooldown.set(index, Date.now() + 300000);
        this.debug('第 ' + (index + 1) + ' 个密钥暂不可用，5 分钟后重试');
        await response.body?.cancel();
        return null;
      }
      const data: unknown = await response.json();
      if (!data || typeof data !== 'object') throw new Error('响应格式无效');
      return { ok: response.ok, data: data as Record<string, unknown> };
    } finally {
      cancel();
      this.requests.delete(controller);
    }
  }

  async submit(style: string, noise: string, x2: string, input: string): Promise<Submission> {
    const body = JSON.stringify({ style, noise, x2, input });
    for (const index of this.keys.keys()) {
      if (!this.available(index)) continue;
      try {
        const result = await this.request(index, '', body);
        if (!result) continue;
        if (result.ok && result.data.tid) return { taskId: String(result.data.tid), keyIndex: index };
        return { error: typeof result.data.error === 'string' ? result.data.error : '提交失败' };
      } catch {
        // 请求可能已被服务器接受，超时后不自动重复提交付费任务。
        return { error: '请求超时或响应异常，请确认任务状态后重试' };
      }
    }
    return { error: '所有 API Key 均不可用' };
  }

  async query(taskIds: string[], owner?: number) {
    const results: Record<string, TaskResult> = Object.create(null);
    const remaining = new Set(taskIds);
    // 后台任务只使用提交它的密钥，手动查询兼容旧任务。
    const indices = owner == null ? this.keys.keys() : [owner];
    for (const index of indices) {
      if (!this.available(index) || !remaining.size) continue;
      const ids = [...remaining];
      for (let i = 0; i < ids.length && this.available(index); i += 20) {
        const batch = ids.slice(i, i + 20);
        try {
          const response = await this.request(index, batch.map(encodeURIComponent).join(','));
          if (!response?.ok) continue;
          for (const id of batch) {
            const row = response.data[id] as Partial<TaskResult> | undefined;
            if (typeof row?.status !== 'string') continue;
            if (row.status === 'success' && (typeof row.url !== 'string' || !row.url)) continue;
            results[id] = row as TaskResult;
            remaining.delete(id);
          }
        } catch {
          if (!this.stopped) this.debug('任务查询请求失败，保留待处理任务');
        }
      }
    }
    return results;
  }
}
