import type { Context } from 'koishi';

function mime(bytes: Buffer): string {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (/^GIF8[79]a/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (/^ftyp(avis|avif)/.test(bytes.toString('ascii', 4, 12))) return 'image/avif';
  throw new Error('图源返回了未知格式或非图片内容');
}

async function decode(response: Response, limit: number) {
  if (!response.ok) {
    await response.body?.cancel().catch((): void => {});
    throw new Error(`HTTP ${response.status}`);
  }
  if (!response.body) throw new Error('图源响应为空');
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    // 分块计数，不能只依赖响应头中的长度
    if (Number(response.headers.get('content-length')) > limit) throw new Error('图片超过大小限制');
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new Error('图片超过大小限制');
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch((): void => {});
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks, size);
  return `data:${mime(bytes)};base64,${bytes.toString('base64')}`;
}

interface Limits { concurrency: number; timeout: number; maxSizeMB: number }

export function createDownloader(ctx: Context, config: Limits) {
  const running = new Set<AbortController>();
  const queue: (() => void)[] = [];
  let stopped = false;
  ctx.on('dispose', () => {
    stopped = true;
    for (const controller of running) controller.abort();
    for (const resume of queue.splice(0)) resume();
  });

  // 所有图源共用并发上限，避免不同指令叠加占满连接
  let occupied = 0;
  return async (url: string) => {
    if (stopped) return;
    if (occupied >= config.concurrency) {
      if (queue.length >= 64) throw new Error('图源请求队列已满');
      await new Promise<void>(resolve => queue.push(resolve));
      if (stopped) return;
    } else {
      occupied++;
    }
    const controller = new AbortController();
    running.add(controller);
    try {
      for (let attempt = 0; attempt < 2 && !stopped; attempt++) {
        try {
          return await ctx.http.get(url, {
            timeout: config.timeout,
            signal: controller.signal,
            validateStatus: () => true,
            responseType: raw => decode(raw, config.maxSizeMB * 1024 * 1024),
          });
        } catch (error) {
          if (stopped) return;
          // 格式和大小错误无需重试
          if (attempt || !(error instanceof Error) || !/timeout|fetch .*failed|HTTP 5\d\d/i.test(error.message)) throw error;
        }
      }
    } finally {
      running.delete(controller);
      const resume = queue.shift();
      if (resume) resume();
      else occupied--;
    }
  };
}
