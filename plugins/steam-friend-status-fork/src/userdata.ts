import type { Context } from "koishi";
import { resolve, join } from "node:path";
import { UserFile } from "./user-file";

interface GameSession {
  gameName: string;
  startTime: number;
}

type UserNicknames = Record<string, string>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSession(value: unknown): value is GameSession {
  return isRecord(value) && typeof value.gameName === "string" && Number.isFinite(value.startTime);
}

function isNicknames(value: unknown): value is UserNicknames {
  return isRecord(value) && Object.values(value).every(name => typeof name === "string");
}

interface UserFiles {
  sessions: UserFile<GameSession>;
  nicknames: UserFile<UserNicknames>;
  owners: number;
}

const shared = new Map<string, UserFiles>();
const instances = new WeakMap<Context, UserFiles>();

// 同一数据目录的实例共用读写队列，最后一个实例卸载后释放缓存。
export function openUserData(ctx: Context) {
  const dir = resolve(ctx.baseDir, "data", "steam-friend-status");
  const key = process.platform === "win32" ? dir.toLowerCase() : dir;
  let files = shared.get(key);
  if (!files) {
    files = {
      sessions: new UserFile(join(dir, "game-sessions.json"), isSession),
      nicknames: new UserFile(join(dir, "user-nicknames.json"), isNicknames),
      owners: 0,
    };
    shared.set(key, files);
  }
  files.owners++;
  instances.set(ctx, files);

  return async () => {
    if (!instances.delete(ctx)) return;
    await Promise.all([files.sessions.drain(), files.nicknames.drain()]);
    if (--files.owners === 0) shared.delete(key);
  };
}

export async function startGameSession(ctx: Context, userId: string, gameName: string): Promise<void> {
  const startTime = Date.now();
  await instances.get(ctx)?.sessions.access(userId, () => ({ gameName, startTime }));
}

export async function endGameSession(ctx: Context, userId: string): Promise<number | null> {
  const endTime = Date.now();
  const session = await instances.get(ctx)?.sessions.access(userId, () => undefined);
  return session ? Math.floor((endTime - session.startTime) / 60000) : null;
}

export async function getGameSession(ctx: Context, userId: string): Promise<GameSession | null> {
  const session = await instances.get(ctx)?.sessions.access(userId);
  return session ? { ...session } : null;
}

export async function setUserNickname(ctx: Context, userId: string, channelId: string, nickname: string): Promise<void> {
  await instances.get(ctx)?.nicknames.access(userId, names =>
    names?.[channelId] === nickname ? names : { ...names, [channelId]: nickname },
  );
}

export async function getUserNickname(ctx: Context, userId: string, channelId: string): Promise<string | null> {
  const names = await instances.get(ctx)?.nicknames.access(userId);
  const nickname = names?.[channelId];
  return typeof nickname === "string" ? nickname : null;
}

export async function deleteUserNickname(ctx: Context, userId: string, channelId: string): Promise<void> {
  await instances.get(ctx)?.nicknames.access(userId, names => {
    if (typeof names?.[channelId] !== "string") return names;
    const next = { ...names };
    delete next[channelId];
    return Object.keys(next).length ? next : undefined;
  });
}

export async function deleteAllUserNicknames(ctx: Context, userId: string): Promise<void> {
  await instances.get(ctx)?.nicknames.access(userId, () => undefined);
}

/**
 * 格式化游玩时长
 */
export function formatPlayTime(minutes: number): string {
  if (minutes < 60) {
    return `${minutes}分钟`;
  }
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (remainingMinutes === 0) {
    return `${hours}小时`;
  }
  return `${hours}小时${remainingMinutes}分钟`;
}
