import { $, Context } from 'koishi';
import type { Config } from '../config';
import type { Settlement } from '../settlement';
import { isUserAllowed, getUserCurrency, updateUserCurrency } from '../utils';

export function applyMaintenanceCommand(ctx: Context, config: Config, settlement: Settlement) {
  ctx.command(`impartpro/${config.commandList.command2}`)
    .userFields(["id", "name", "permissions"])
    .action(({ session }) => settlement.purchase(session, async () => {
      const userId = session.userId;
      if (!await isUserAllowed(ctx, userId, session.channelId)) {
        if (config.notallowtip) return session.text('.not-allowed');
        return;
      }

      const [record] = await ctx.database.get('impartpro', { userid: userId });
      if (!record) return session.text('.not-initialized');
      const uid = String(session.user.id);
      const rate = config.maintenanceCostPerUnit;
      const available = await getUserCurrency(ctx, uid, config.currency);
      const maximum = Math.floor(available * rate);
      if (!Number.isFinite(maximum) || maximum <= 0) return session.text('.insufficient-currency');

      await session.send(session.text('.purchase-prompt', [maximum]));
      const response = (await session.prompt())?.trim();
      const length = Number(response);
      if (!/^\d+$/.test(response ?? '') || !Number.isSafeInteger(length) || length <= 0) return session.text('.invalid-input');
      if (length > maximum) return session.text('.currency-not-enough-for-purchase');

      return settlement.run(session, async save => {
        // 输入期间余额、频道和权限可能已变化。
        if (!await isUserAllowed(ctx, userId, session.channelId)) {
          if (config.notallowtip) return session.text('.not-allowed');
          return;
        }
        const [latest] = await ctx.database.get('impartpro', { userid: userId });
        if (!latest) return session.text('.not-initialized');
        const amount = length / rate;
        const balance = await getUserCurrency(ctx, uid, config.currency);
        if (balance < amount) return session.text('.currency-not-enough-for-purchase');
        const channelId = [...new Set([...(latest.channelId ?? []), session.channelId])];
        const result = session.text('.purchase-success', [amount, length]);
        await updateUserCurrency(ctx, uid, -amount, config.currency);
        save(() => updateUserCurrency(ctx, uid, amount, config.currency));
        const write = await ctx.database.set('impartpro', { userid: userId }, row => ({
          length: $.add(row.length, length), channelId,
        }));
        if (write?.matched === 0) throw new Error('购买时用户记录已失效');
        return result;
      });
    }));
}
