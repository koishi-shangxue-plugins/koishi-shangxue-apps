import type { Bot, Context } from "koishi";
import type { Config } from "./config";
import { logError } from "./utils";

// 一次发送可能产生多条消息，撤回时只持有机器人、频道和有效回执。
export function scheduleRecall(ctx: Context, config: Config, bot: Bot, channelId: string, ids: string[]) {
  if (!config.deleteMsg || !ctx.scope.isActive || !ids?.length) return;
  const unique = new Set(ids.filter(id => typeof id === "string" && id.length));
  if (!unique.size) return;
  ctx.setTimeout(async () => {
    for (const id of unique) {
      if (!ctx.scope.isActive) return;
      try {
        await bot.deleteMessage(channelId, id);
      } catch (error) {
        logError(`撤回消息失败：${error}`);
      }
    }
  }, (config.deleteMsgtime ?? 30) * 1000);
}
