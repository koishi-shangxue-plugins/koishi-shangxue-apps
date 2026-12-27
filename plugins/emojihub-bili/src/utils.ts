import { Logger } from "koishi";
import fs from 'node:fs';
import path from "node:path";
import { Config } from "./config";

const logger = new Logger('emojihub-bili');

// 最近活跃的用户和频道优先保留，避免长期运行时记录无限增长。
export function remember<T>(cache: Map<string, T>, key: string, value: T) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > 4096) cache.delete(cache.keys().next().value);
}

export function logInfoformat(config: Config, USER: string | null, command: string, message: string) {
  if (config.debugLogging) {
    if (USER) {
      logger.info(`\n${USER} 频道触发表情包\n使用指令： ${command}\n${message}`);
    } else {
      logger.info(message);
    }
  }
}

export function logError(message: unknown) {
  logger.error(message);
}

export function logInfo(config: Config, ...args: unknown[]) {
  if (config.debugLogging) {
    if (args.length > 0 && String(args[0]).length < 500) {
      logger.info(args[0], ...args.slice(1));
    }
  }
}

// 图片名称和 Markdown 模板均为字符串，保留未知占位符。
export function replacePlaceholders(content: string, context: Record<string, unknown>): string {
  return content.replace(/\{\{\.([^}]+)\}\}|\$\{([^}]+)\}/g, (match: string, first: string, second: string) => {
    let value: unknown = context;
    for (const key of (first || second).split('.')) {
      if (!value || typeof value !== 'object' || !(key in value)) return match;
      value = (value as Record<string, unknown>)[key];
    }
    return value == null ? match : String(value);
  });
}

export async function getAllFiles(
  dir: string, recursive = true, accept: (file: string) => boolean = () => true, signal?: AbortSignal,
): Promise<string[]> {
  const files: string[] = [];
  const directories = [dir];
  // 限制目录并发，直接收集匹配文件，避免递归展开大型数组。
  while (directories.length) {
    signal?.throwIfAborted();
    const batch = directories.splice(-8);
    await Promise.all(batch.map(async current => {
      const entries = await fs.promises.readdir(current, { withFileTypes: true });
      signal?.throwIfAborted();
      for (const entry of entries) {
        if (entry.isFile() && accept(entry.name)) files.push(path.join(current, entry.name));
        else if (recursive && entry.isDirectory()) directories.push(path.join(current, entry.name));
      }
    }));
  }
  return files;
}

export function getVirtualFilename(filePath: string, rootFolderPath: string) {
  const relativePath = path.relative(rootFolderPath, filePath);
  const parts = relativePath.split(path.sep);
  const filename = parts.join(''); // 使用点号连接路径部分
  return filename;
}

export { logger };
