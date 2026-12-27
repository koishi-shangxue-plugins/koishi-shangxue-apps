import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export type Matcher = (text: string) => string[];

export async function createMatcher(directory: string, signal?: AbortSignal): Promise<Matcher> {
  const files = await readdir(directory);
  signal?.throwIfAborted();
  const contents = await Promise.all(files.map(file => readFile(join(directory, file), { encoding: 'utf8', signal })));
  signal?.throwIfAborted();
  const words = new Map<string, string>();
  for (const data of contents) {
    for (const line of data.split('\n')) {
      const word = line.trim();
      const key = word.toLowerCase();
      if (key && !words.has(key)) words.set(key, word);
    }
  }
  // 按首字符分桶，命中后按原词库的先后顺序返回。
  const keys = [...words.keys()];
  const buckets = new Map<string, number[]>();
  keys.forEach((key, index) => {
    const first = String.fromCodePoint(key.codePointAt(0)!);
    if (!buckets.has(first)) buckets.set(first, []);
    buckets.get(first)!.push(index);
  });
  return text => {
    const hits: number[] = [];
    for (const first of new Set(text)) {
      for (const index of buckets.get(first) ?? []) {
        if (text.includes(keys[index])) hits.push(index);
      }
    }
    return hits.sort((a, b) => a - b).map(index => words.get(keys[index])!);
  };
}
