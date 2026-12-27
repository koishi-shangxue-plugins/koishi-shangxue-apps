import type { Context, Session } from 'koishi';
import { h } from 'koishi';
import type { PluginConfig } from './index';

const extensions: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
};

export function extractUrls(content?: string): string[] {
  if (!content) return [];
  const valid = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
  const images = h.select(content, 'img').map(item => item.attrs.src as unknown).filter(valid);
  return images.length ? images : h.select(content, 'mface').map(item => item.attrs.url as unknown).filter(valid);
}

export function filenameFor(session: Session, config: PluginConfig, explicit?: string): string {
  const date = new Date();
  const digits = (value: number) => String(value).padStart(2, '0');
  const variables: Record<string, string> = {
    YYYY: String(date.getFullYear()), MM: digits(date.getMonth() + 1), DD: digits(date.getDate()),
    A: String(Math.floor(Math.random() * 10)),
    BB: digits(Math.floor(Math.random() * 100)),
    CCC: String(Math.floor(Math.random() * 1000)).padStart(3, '0'),
  };

  const filename = explicit || config.autoRenameRules.replace(/\$\{([^}]+)\}/g, (match: string, key: string) => {
    if (Object.prototype.hasOwnProperty.call(variables, key)) return variables[key];
    const [root, ...parts] = key.split('.');
    let value: unknown = root === 'session' ? session : root === 'config' ? config : undefined;
    for (const part of parts) {
      if (!value || typeof value !== 'object') return match;
      value = (value as Record<string, unknown>)[part];
    }
    return value == null || typeof value === 'object' || typeof value === 'function' ? match : String(value);
  });

  // 手动命名和模板都只生成文件名，保存目录来自配置。
  return filename.replace(/[\u0000-\u001f\u007f-\u009f/\\:*?"<>|]/g, '_').trim() || 'image';
}

export async function downloadImage(ctx: Context, url: string, warn: (message: string) => void) {
  const file = await ctx.http.file(url, { timeout: 30000 });
  if (!file?.data?.byteLength) throw new Error('下载的图片为空');
  const mime = (file.type || file.mime || '').split(';')[0].trim().toLowerCase();
  const extension = Object.prototype.hasOwnProperty.call(extensions, mime) && extensions[mime];
  if (!extension && ctx.scope.isActive) warn(`未知的图片类型：${mime || '空'}，使用 .png 后缀`);
  return { buffer: Buffer.from(file.data), extension: extension || '.png' };
}
