import { Logger, h } from "koishi";
import fs from 'node:fs';
import path from "node:path";
import { Config } from "./config";

const logger = new Logger('emojihub-bili');

export function logInfoformat(config: Config, USER, command, message) {
  if (config.consoleinfo) {
    if (USER) {
      logger.info(`\n${USER} 频道触发表情包\n使用指令： ${command}\n${message}`);
    } else {
      logger.info(message);
    }
  }
}

export function logError(message) {
  logger.error(message);
}

export function logInfo(config: Config, ...args: unknown[]) {
  if (config.consoleinfo) {
    if (args.length > 0 && args[0].toString().length < 500) {
      logger.info(args[0], ...args.slice(1));
    }
  }
}

export function replacePlaceholders(content, context, isRawMode = false) {
  // 如果 content 是字符串，直接替换占位符
  if (typeof content === 'string') {
    if (!/\{\{\.([^}]+)\}\}|\$\{([^}]+)\}/.test(content)) {
      return isRawMode ? content : [content];
    }

    const value = content.replace(/\{\{\.([^}]+)\}\}|\$\{([^}]+)\}/g, (match, p1, p2) => {
      const key = p1 || p2;
      // 从 context 中查找占位符对应的值
      const replacement = key.split('.').reduce((obj, k) => {
        if (typeof obj === 'object' && obj !== null && k in obj) {
          return (obj as Record<string, unknown>)[k];
        }
        return undefined;
      }, context as unknown) || match;
      return replacement;
    });

    return isRawMode ? value : [value];
  }

  // 如果 content 是对象或数组，递归处理
  if (typeof content === 'object' && content !== null) {
    if (Array.isArray(content)) {
      return content.map(item => replacePlaceholders(item, context, isRawMode));
    } else {
      const result: Record<string, unknown> = {};
      for (const key in content) {
        result[key] = replacePlaceholders(content[key], context, isRawMode);
      }
      return result;
    }
  }

  // 其他情况直接返回
  return content;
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
