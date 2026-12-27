import { $, Context, h } from 'koishi';
import type { Config } from '../config';
import type { Settlement } from '../settlement';
import type { ImpartproTable } from '../types';
import { isUserAllowed, updateUserCurrency, loggerinfo } from '../utils';

function randomLength([base, variance]: number[]): number {
  const min = base * (1 - variance / 100);
  const max = base * (1 + variance / 100);
  return min + Math.random() * (max - min);
}

export function applyDuelCommand(ctx: Context, config: Config, settlement: Settlement) {
  ctx.command('impartpro/' + config.commandList.command4 + ' [user]')
    .example(config.commandList.command4 + ' @用户')
    .userFields(["id", "name", "permissions"])
    .action(async ({ session }, user) => {
      if (!user) return session.text('.no-duel-target');
      const target = h.parse(user)[0];
      if (target?.type !== 'at') return session.text('.invalid-user-format');
      const userId = target.attrs.id;
      if (!userId || session.userId === userId) return session.text('.invalid-user');
      if (!settlement.accept(session, 'duel')) return;

      return settlement.run(session, async save => {
        if (!await isUserAllowed(ctx, session.userId, session.channelId)) {
          if (config.notallowtip) return session.text('.not-allowed');
          return;
        }
        const [attacker] = await ctx.database.get('impartpro', { userid: session.userId });
        if (!attacker) return session.text('.not-initialized');
        const [defender] = await ctx.database.get('impartpro', { userid: userId });
        if (!defender) return session.text('.target-not-initialized');

        const now = Date.now();
        const last = Math.max(Date.parse(attacker.lastDuelTime) || 0, Date.parse(defender.lastDuelTime) || 0);
        const remaining = config.duelCooldownTime * 1000 - (now - last);
        if (remaining > 0) return session.text('.duel-cooldown', [Math.ceil(remaining / 1000)]);

        const diff = Math.abs(attacker.length - defender.length);
        const rate = config.duelWinRateFactor.find(item => diff >= item.minlength && diff < item.maxlength)?.rate ?? 50;
        const adjustment = attacker.length > defender.length ? -config.duelWinRateFactor2 : config.duelWinRateFactor2;
        const chance = Math.min(100, Math.max(0, rate + adjustment));
        const won = Math.random() * 100 < chance;
        const growth = randomLength(config.duelWinGrowthRange);
        const loss = randomLength(config.duelLossReductionRange);
        const reward = loss * (config.duelLossCurrency / 100);
        const uid = won && reward
          ? (await ctx.database.get('binding', { platform: session.platform, pid: userId }))[0]?.aid
          : session.user.id;
        if (!uid && reward) return session.text('.target-not-initialized');

        const result = session.text('.duel-result', [
          h.at(session.userId), won ? '胜利' : '失败',
          h.at(session.userId), won ? '增加' : '减少', (won ? growth : loss).toFixed(2),
          h.at(userId), won ? '减少' : '增加', (won ? loss : growth).toFixed(2),
          reward.toFixed(2),
        ]);
        loggerinfo(ctx, config, '攻击者 ' + session.userId + ' 胜率 ' + chance.toFixed(2) + '%');

        // 先写双方，再发放奖励。补偿时只恢复本次写入的版本。
        const lastDuelTime = new Date(now).toISOString();
        async function change(record: ImpartproTable, delta: number) {
          const { userid, channelId, lastDuelTime: previous } = record;
          const write = await ctx.database.set('impartpro', { userid, lastDuelTime: previous }, row => ({
            length: $.add(row.length, delta),
            lastDuelTime,
            channelId: [...new Set([...(channelId ?? []), session.channelId])],
          }));
          if (write?.matched === 0) throw new Error('决斗记录已发生变化');
          save(async () => {
            const undo = await ctx.database.set('impartpro', { userid, lastDuelTime }, row => ({
              length: $.sub(row.length, delta), channelId, lastDuelTime: previous,
            }));
            if (undo?.matched === 0) throw new Error('无法恢复已变化的决斗记录');
          });
        }
        await change(attacker, won ? growth : -loss);
        await change(defender, won ? -loss : growth);
        if (reward) await updateUserCurrency(ctx, String(uid), reward, config.currency);
        return result;
      });
    });
}
