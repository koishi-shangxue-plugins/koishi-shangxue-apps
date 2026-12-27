import { Context, Universal, h } from "koishi";
import { downloadAvatar } from "./database";
import type { DeliveryStore } from "./deliveries";
import { getGameChangeImg } from "./image";
import { PluginLogger } from "./logger";
import { getSteamUserInfoByDatabase } from "./steam";
import { GameChangeInfo, SteamUser, SteamUserInfo } from "./types";
import {
  endGameSession,
  formatPlayTime,
  getGameSession,
  getUserNickname,
  startGameSession,
} from "./userdata";

export interface SteamBroadcastConfig {
  SteamApiKey: string;
  useSteamName: boolean;
  broadcastWithImage: boolean;
}

type SteamPlayer = SteamUserInfo["response"]["players"][number];

// 轮询 Steam 状态，并按用户绑定过的群组进行播报
export async function pollSteamBroadcast(
  ctx: Context,
  config: SteamBroadcastConfig,
  logger: PluginLogger,
  store: DeliveryStore,
  shouldStop: () => boolean,
): Promise<void> {
  // 先读取开启播报的频道，全部关闭时不发送任何 Steam 请求
  const channels = await ctx.database.get("channel", { usingSteam: true });
  if (shouldStop()) return;
  if (channels.length === 0) {
    await store.run(async () => store.entries.clear());
    logger.debug("没有开启 Steam 群播报的频道，跳过本轮轮询");
    return;
  }
  // 只查询仍有关联群组开启播报的用户
  const enabledChannelIds = new Set(channels.map((channel) => channel.id));
  const allUserData = (
    await ctx.database.select("SteamUser").execute()
  ).filter((user) =>
    user.effectGroups.some((channelId) => enabledChannelIds.has(channelId)),
  );
  if (shouldStop()) return;
  if (allUserData.length === 0) {
    await store.run(async () => store.entries.clear());
    logger.debug("开启播报的群组中没有已绑定的 Steam 用户，跳过本轮轮询");
    return;
  }
  const steamUserInfo = await getSteamUserInfoByDatabase(
    ctx,
    allUserData,
    config.SteamApiKey,
  );
  if (shouldStop()) return;
  await store.run(async () => {
    store.expire();
    // 重试期间可能发生退订、解绑或切换机器人，补发前重新核对。
    if (store.entries.size) {
      const [latestChannels, latestUsers] = await Promise.all([
        ctx.database.get("channel", { usingSteam: true }),
        ctx.database.get("SteamUser", { userId: allUserData.map(user => user.userId) }),
      ]);
      if (shouldStop()) return;
      const enabled = new Set(latestChannels.map(channel => channel.id));
      const users = latestUsers.filter(user => user.effectGroups.some(id => enabled.has(id)));
      await deliver(ctx, config, logger, store, shouldStop, steamUserInfo, latestChannels, users);
      return;
    }
    await deliver(ctx, config, logger, store, shouldStop, steamUserInfo, channels, allUserData);
  });
}

async function deliver(
  ctx: Context,
  config: SteamBroadcastConfig,
  logger: PluginLogger,
  store: DeliveryStore,
  shouldStop: () => boolean,
  steamUserInfo: SteamUserInfo | undefined,
  channels: { platform: string; id: string; assignee: string }[],
  allUserData: SteamUser[],
) {
  const deliveries = store.entries;
  if (!steamUserInfo) logger.warn("Steam 用户状态获取失败，本轮保留上次播报状态");
  const players = new Map(steamUserInfo?.response.players.map(player => [player.steamid, player] as const));
  const destinationOf = (channel: typeof channels[number]) => JSON.stringify([channel.platform, channel.id]);
  const subscribed = new Set(allUserData.map(user => user.userId));
  for (const id of deliveries.keys()) {
    if (!subscribed.has(id)) deliveries.delete(id);
  }

  for (const user of allUserData) {
    if (shouldStop()) return;
    const pending = deliveries.get(user.userId);
    const player = players.get(user.steamId);
    const targetChannels = pending ? channels.filter(channel => user.effectGroups.includes(channel.id)) : undefined;
    if (pending) {
      const targets = new Set(targetChannels.map(destinationOf));
      for (const key of pending.channels.keys()) {
        if (!targets.has(key)) pending.channels.delete(key);
      }
      if (!pending.channels.size) deliveries.delete(user.userId);
    }
    // API 暂时遗漏用户时，不把缺失误判为下线。
    if (!player) continue;
    if (user.steamName !== player.personaname) {
      await ctx.database.set("SteamUser", { steamId: user.steamId }, { steamName: player.personaname });
    }

    const current = player.gameextrainfo?.trim() || "";
    const previous = user.lastPlayedGame?.trim() || "";
    const delivery = store.get(user, current, previous);
    if (!delivery) continue;

    const playTime = previous && previous !== current
      ? await getCurrentPlayTime(ctx, user.userId, previous) : undefined;
    if (shouldStop()) return;
    const userName = config.useSteamName ? player.personaname : user.userName;
    const images = new Map<string, h | undefined>();

    for (const channel of targetChannels ?? channels.filter(channel => user.effectGroups.includes(channel.id))) {
      if (shouldStop()) return;
      const destination = destinationOf(channel);
      // 离线群保留上次真正送达的游戏；状态再次改变时直接合并到最新状态。
      const last = delivery.channels.get(destination) ?? { game: previous, playTime };
      if (last.game === previous && !last.playTime) last.playTime = playTime;
      delivery.channels.set(destination, last);
      if (last.game === current) continue;
      const change: GameChangeInfo = {
        userId: user.userId,
        userName,
        status: !last.game ? "start" : current ? "change" : "stop",
        oldGame: last.game || undefined,
        newGame: current || undefined,
        playTime: last.playTime,
      };
      const bot = ctx.bots[`${channel.platform}:${channel.assignee}`] ||
        Object.values(ctx.bots).find(item => item.platform === channel.platform &&
          (item.selfId === channel.assignee || item.user?.id === channel.assignee));
      if (bot?.status !== Universal.Status.ONLINE) continue;

      try {
        const nickname = await getUserNickname(ctx, user.userId, channel.id);
        if (shouldStop()) return;
        const text = buildBroadcastText(nickname || userName, change);
        if (config.broadcastWithImage) {
          // 开始和切换都展示当前游戏；结束可能涉及不同游戏，按旧游戏复用图片。
          const imageKey = current || last.game;
          if (!images.has(imageKey)) {
            images.set(imageKey, await getGameChangeImg(ctx, player, change).catch((error: unknown): undefined => {
              logger.warn("生成游戏变化图片失败，降级为文字播报:", error);
              return undefined;
            }));
          }
        }
        if (shouldStop()) return;
        if (bot.status !== Universal.Status.ONLINE) continue;
        const rendered = images.get(current || last.game);
        const ids = await bot.sendMessage(channel.id, rendered ? [h.text(text), rendered] : text);
        if (!ids?.length) throw new Error("未返回消息编号");
        delivery.channels.set(destination, { game: current });
        logger.debug(`已向群组 ${channel.id} 播报用户 ${user.userId}: ${text}`);
      } catch (error) {
        logger.warn(`向群组 ${channel.id} 发送消息失败:`, error);
      }
    }

    if (shouldStop()) return;
    if (previous !== current) {
      // 游戏会话独立于各群的发送结果，避免长期离线的群阻塞其他群。
      try {
        // 有未送达群时先落盘，避免重启后只剩已更新的游戏状态。
        if ([...delivery.channels.values()].some(state => state.game !== current)) await store.save();
        if (shouldStop()) return;
        await ctx.database.set("SteamUser", { userId: user.userId, steamId: user.steamId }, { lastPlayedGame: current });
      } catch (error) {
        logger.error("更新 Steam 游戏状态失败:", error);
        continue;
      }
      if (current) await startGameSession(ctx, user.userId, current);
      else await endGameSession(ctx, user.userId);
    }
    for (const [destination, state] of delivery.channels) {
      if (state.game === current) delivery.channels.delete(destination);
    }
    if (!delivery.channels.size) deliveries.delete(user.userId);
  }
}

// 更新所有已绑定用户的头像
export async function updatePlayerHeadshots(
  ctx: Context,
  config: SteamBroadcastConfig,
  logger: PluginLogger,
): Promise<void> {
  const allUserData = await ctx.database.select("SteamUser").execute();
  const steamUserInfo = await getSteamUserInfoByDatabase(
    ctx,
    allUserData,
    config.SteamApiKey,
  );
  if (!steamUserInfo) {
    logger.warn("获取 Steam 用户信息失败，跳过头像更新");
    return;
  }

  for (const player of steamUserInfo.response.players) {
    const success = await downloadPlayerAvatar(ctx, player);
    if (!success) {
      logger.error(`更新头像失败 (SteamID: ${player.steamid})`);
    }
  }
}

async function getCurrentPlayTime(
  ctx: Context,
  userId: string,
  gameName: string,
): Promise<string | undefined> {
  const session = await getGameSession(ctx, userId);
  if (session?.gameName !== gameName) return undefined;

  const minutes = Math.floor((Date.now() - session.startTime) / 60000);
  return minutes > 0 ? formatPlayTime(minutes) : undefined;
}

function buildBroadcastText(
  displayName: string,
  changeInfo: GameChangeInfo,
): string {
  if (changeInfo.status === "start") {
    return `${displayName} 开始玩 ${changeInfo.newGame} 了`;
  }

  if (changeInfo.status === "stop") {
    return changeInfo.playTime
      ? `${displayName} 不玩 ${changeInfo.oldGame} 了，玩了 ${changeInfo.playTime}`
      : `${displayName} 不玩 ${changeInfo.oldGame} 了`;
  }

  return changeInfo.playTime
    ? `${displayName} 不玩 ${changeInfo.oldGame} 了，玩了 ${changeInfo.playTime}，开始玩 ${changeInfo.newGame} 了`
    : `${displayName} 不玩 ${changeInfo.oldGame} 了，开始玩 ${changeInfo.newGame} 了`;
}

async function downloadPlayerAvatar(
  ctx: Context,
  player: SteamPlayer,
): Promise<boolean> {
  return downloadAvatar(ctx, player.avatarmedium, player.steamid);
}
