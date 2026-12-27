import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, basename } from "node:path";
import { getPluginLogger } from "./logger";

async function version(file: string): Promise<string> {
  const { ino, mtimeNs, size } = await stat(file, { bigint: true });
  return [ino, mtimeNs, size].join(":");
}

type Update<T> = (current: Readonly<T> | undefined) => T | undefined;

export class UserFile<T extends object> {
  private tail: Promise<void> = Promise.resolve();
  private cache?: { version: string; rows: Map<string, T> };

  constructor(
    private readonly file: string,
    private readonly valid: (value: unknown) => value is T,
  ) {}

  // 读、改、写作为同一项排队，返回变更前的记录，供结束游戏时计算时长。
  access(id: string, update?: Update<T>): Promise<Readonly<T> | undefined> {
    const task = this.tail.then(async () => {
      const rows = await this.load();
      const current = rows.get(id);
      if (!update) return current;
      const next = update(current);
      if (next === current) return current;
      const copy = new Map(rows);
      if (next === undefined) copy.delete(id);
      else copy.set(id, next);
      await this.save(copy);
      return current;
    }).catch((error: unknown): undefined => {
      getPluginLogger().warn(`访问 Steam 用户数据 ${basename(this.file)} 失败，保留原文件`, error);
      return undefined;
    });
    this.tail = task.then(() => {});
    return task;
  }

  drain(): Promise<void> {
    return this.tail;
  }

  private async load(): Promise<Map<string, T>> {
    let stamp: string;
    try {
      stamp = await version(this.file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.cache = undefined;
      return new Map();
    }
    if (this.cache?.version === stamp) return this.cache.rows;

    // 仅文件缺失时从空表开始，损坏或不可读的文件不能被覆盖。
    const data: unknown = JSON.parse(await readFile(this.file, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("用户数据格式无效");
    const rows = new Map<string, T>();
    for (const [id, value] of Object.entries(data)) {
      if (!this.valid(value)) throw new Error("用户记录格式无效");
      rows.set(id, value);
    }
    this.cache = { version: stamp, rows };
    return rows;
  }

  private async save(rows: Map<string, T>): Promise<void> {
    const temp = this.file + "." + randomUUID() + ".tmp";
    await mkdir(dirname(this.file), { recursive: true });
    try {
      await writeFile(temp, JSON.stringify(Object.fromEntries(rows), null, 2), "utf8");
      const stamp = await version(temp);
      // 在同一目录原子替换，成功后才更新缓存。
      await rename(temp, this.file);
      this.cache = { version: stamp, rows };
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }
}
