import { Context, h, Universal } from "koishi";
import { } from "koishi-plugin-cron";
import type { Config } from "./config";
import { determineImagePath } from "./core";
import { scheduleRecall } from "./receipts";
import { logError, logInfo, remember } from "./utils";

export function registerAutomatic(ctx: Context, config: Config) {
  const groups = new Map(config.groupListmapping?.map(group => [group.groupList, group] as const));
  const commands = new Map(config.MoreEmojiHubList.map(item => [item.command, item] as const));

  async function getEmoji(channelId: string, list: string) {
    if (Math.random() >= (config.triggerprobability ?? 0.8)) return;
    const choices = list?.split(/\n|,|，/).map(cmd => cmd.trim()).filter(Boolean);
    if (!choices?.length) return;
    const item = commands.get(choices[Math.floor(Math.random() * choices.length)]);
    if (!item) return;
    logInfo(config, `自动发送表情包：${channelId} / ${item.command}`);
    const result = await determineImagePath(item.source_url, config, channelId, item.command, ctx);
    if (ctx.scope.isActive && result.imageUrl) return h.image(result.imageUrl);
  }

  if (config.autoEmoji === "定量消息发送" && (groups.size || config.allgroupautoEmoji)) {
    const counts = new Map<string, number>();
    ctx.on("dispose", () => counts.clear());
    ctx.middleware(async (session, next) => {
      const { channelId, bot } = session;
      const group = groups.get(channelId);
      // 配置表的 enable 表示禁用该群，优先于全群开关。
      if (group?.enable || (!group && !config.allgroupautoEmoji)) return next();
      const key = JSON.stringify([bot.sid, channelId]);
      const count = (counts.get(key) ?? 0) + 1;
      const threshold = (group ? group.count : config.count) ?? 30;
      if (count < threshold) {
        remember(counts, key, count);
        return next();
      }
      // 在首次异步操作前重置，避免并发消息重复触发。
      counts.delete(key);
      try {
        const image = await getEmoji(channelId, group ? group.defaultemojicommand : config.allgroupemojicommand);
        if (ctx.scope.isActive && image) {
          const ids = await session.send(image);
          scheduleRecall(ctx, config, bot, channelId, ids);
        }
      } catch (error) {
        logError(`定量发送图片失败：${error}`);
      }
      return next();
    }, config.middleware);
    return;
  }

  if (config.autoEmoji !== "定时发送" || !groups.size) return;
  // cron 服务可晚于插件就绪，服务移除时由子上下文清理全部任务。
  ctx.inject(["cron"], cronCtx => {
    for (const [channelId, group] of groups) {
      if (group.enable || !group.cronTime) continue;
      let running = false;
      try {
        cronCtx.cron(group.cronTime, async () => {
          if (running || !cronCtx.scope.isActive) return;
          running = true;
          try {
            // 每次执行重新获取在线实例，支持启动后上线及断线重连。
            const bot = Object.values(ctx.bots).find(item => item.status === Universal.Status.ONLINE &&
              (item.selfId === config.botId || item.user?.id === config.botId));
            if (!bot) {
              logInfo(config, `定时发送跳过离线机器人：${config.botId}`);
              return;
            }
            const image = await getEmoji(channelId, group.defaultemojicommand);
            if (!image || !cronCtx.scope.isActive) return;
            // 和 Satori 的 sendPrivateMessage 一致，使用真实私聊频道撤回。
            const target = channelId.startsWith("private:")
              ? (await bot.createDirectChannel(channelId.slice("private:".length))).id
              : channelId;
            if (!cronCtx.scope.isActive || bot.status !== Universal.Status.ONLINE) return;
            const ids = await bot.sendMessage(target, image);
            scheduleRecall(cronCtx, config, bot, target, ids);
          } catch (error) {
            logError(`定时发送图片失败：${error}`);
          } finally {
            running = false;
          }
        });
      } catch (error) {
        logError(`频道 ${channelId} 定时任务注册失败：${error}`);
      }
    }
  });
}
