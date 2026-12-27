import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { PluginLogger } from "./logger";
import type { SteamUser } from "./types";

interface ChannelState {
  game: string;
  playTime?: string;
}

interface Delivery {
  steamId: string;
  boundAt: string;
  changedAt: number;
  observed: string;
  channels: Map<string, ChannelState>;
}

type Saved = Omit<Delivery, "channels"> & {
  userId: string;
  channels: [string, ChannelState][];
};

// 只保存待投递进度，恢复后仍以最新的订阅、绑定和 Steam 状态为准。
export class DeliveryStore {
  readonly entries = new Map<string, Delivery>();
  private readonly file: string;
  private saved = "[]";
  private active?: Promise<void>;
  private stopped = false;

  constructor(
    baseDir: string,
    private readonly persist: boolean,
    private readonly ttl: number,
    private readonly logger: PluginLogger,
  ) {
    this.file = join(baseDir, "data", "steam-friend-status", "pending-deliveries.json");
  }

  async restore() {
    try {
      if (!this.persist) {
        await rm(this.file, { force: true });
        return;
      }
      const content = await readFile(this.file, "utf8");
      if (this.stopped) return;
      const rows: Saved[] = JSON.parse(content);
      if (!Array.isArray(rows)) throw new Error("待播报记录格式无效");
      this.saved = content;
      for (const row of rows) {
        if (!row || typeof row.userId !== "string" || typeof row.observed !== "string" ||
          typeof row.steamId !== "string" || typeof row.boundAt !== "string" ||
          !Number.isFinite(row.changedAt) || !Array.isArray(row.channels)) continue;
        const channels = new Map<string, ChannelState>();
        for (const pair of row.channels) {
          if (!Array.isArray(pair)) continue;
          const [key, state] = pair;
          if (typeof key !== "string" || typeof state?.game !== "string") continue;
          if (state.playTime !== undefined && typeof state.playTime !== "string") continue;
          channels.set(key, { game: state.game, playTime: state.playTime });
        }
        if (channels.size) {
          const { steamId, boundAt, changedAt, observed } = row;
          this.entries.set(row.userId, { steamId, boundAt, changedAt, observed, channels });
        }
      }
      this.expire();
      this.logger.debug("恢复待核对的 Steam 播报用户数", this.entries.size);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.logger.warn("恢复待播报进度失败", error);
    }
  }

  expire() {
    const now = Date.now();
    for (const [id, entry] of this.entries) {
      if (entry.changedAt > now || now - entry.changedAt >= this.ttl) this.entries.delete(id);
    }
  }

  get(user: SteamUser, current: string, previous: string) {
    const boundAt = user.lastUpdateTime ?? "";
    let entry = this.entries.get(user.userId);
    if (entry && (entry.steamId !== user.steamId || entry.boundAt !== boundAt)) {
      this.entries.delete(user.userId);
      entry = undefined;
    }
    if (!entry && current === previous) return;
    if (!entry) {
      entry = { steamId: user.steamId, boundAt, changedAt: Date.now(), observed: current, channels: new Map() };
      this.entries.set(user.userId, entry);
    } else if (entry.observed !== current) {
      // 仅真实切换游戏时刷新期限，重试不续期。
      entry.observed = current;
      entry.changedAt = Date.now();
    }
    return entry;
  }

  async save() {
    if (!this.persist) return;
    const content = JSON.stringify([...this.entries].map(([userId, entry]) => ({
      userId, ...entry, channels: [...entry.channels],
    })));
    if (this.saved === content) return;
    const temp = this.file + "." + randomUUID() + ".tmp";
    try {
      await mkdir(dirname(this.file), { recursive: true });
      await writeFile(temp, content, "utf8");
      await rename(temp, this.file);
      this.saved = content;
    } catch (error) {
      this.logger.warn("保存待播报进度失败，本轮使用内存记录", error);
      await rm(temp, { force: true }).catch(() => {});
    }
  }

  // 卸载只等待已进入投递阶段的操作，不阻塞在 Steam 接口重试上。
  async run(action: () => Promise<void>) {
    if (this.stopped) return;
    this.active = action().finally(() => this.save());
    try {
      await this.active;
    } finally {
      this.active = undefined;
    }
  }

  async stop() {
    this.stopped = true;
    await this.active?.catch(() => {});
    this.entries.clear();
  }
}
