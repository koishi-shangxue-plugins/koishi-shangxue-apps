import { Context, Session } from 'koishi';
import type { DeerPipeTable } from './index';

// 按用户排队，互相帮签时同时占用双方的队列。
interface CostTable {
  checkin_reward: { command: string; cost: number }[];
  store_item: { item: string; cost: number }[];
}

export function createLedger(ctx: Context, config: import('./index').PluginConfig, logger: Context['logger']) {
  const pending = new Map<string, Promise<void>>();
  let stopped = false;
  function stop() {
    stopped = true;
  }

  async function serial(ids: string[], run: () => Promise<void>) {
    const keys = [...new Set(ids.filter(Boolean))];
    const task = Promise.all(keys.map(id => pending.get(id))).then(() => stopped ? undefined : run());
    const done = task.catch(() => {});
    keys.forEach(id => pending.set(id, done));
    try {
      await task;
    } finally {
      for (const id of keys) if (pending.get(id) === done) pending.delete(id);
    }
  }

  function rollMonth(record: DeerPipeTable, month: string) {
    if (!record || record.recordtime === month) return;
    record.recordtime = month;
    record.checkindate = [];
    record.helpsignintimes = '';
    if (config.Reset_Cycle === '每月') record.totaltimes = 0;
  }

  // 在副本上计算，未通过限制或结算失败时不消耗道具。
  async function loadRecord(userid: string, username: string, channelId: string, month: string, create = true): Promise<DeerPipeTable | null> {
    const [row] = await ctx.database.get('deerpipe', { userid });
    if (!row && !create) return null;
    const record: DeerPipeTable = {
      userid,
      username,
      channelId: [...new Set([...(row?.channelId ?? []), channelId])],
      recordtime: row?.recordtime ?? month,
      checkindate: [...(row?.checkindate ?? [])],
      helpsignintimes: row?.helpsignintimes ?? '',
      totaltimes: row?.totaltimes ?? 0,
      allowHelp: row?.allowHelp ?? true,
      itemInventory: [...(row?.itemInventory ?? [])],
    };
    rollMonth(record, month);
    return record;
  }

  // 兼容旧记录“日”和新记录“日=次数”。
  function checkIn(record: DeerPipeTable, day: number): boolean {
    const index = record.checkindate.findIndex(entry => Number(entry.split('=')[0]) === day);
    const count = index < 0 ? 0 : Number(record.checkindate[index].split('=')[1] ?? 1);
    const limit = config.enable_deerpipe ? config.maximum_times_per_day : 1;
    if (!Number.isFinite(count) || count >= limit) return false;
    record.checkindate[index < 0 ? record.checkindate.length : index] = day + '=' + (count + 1);
    record.totaltimes++;
    return true;
  }

  // 先完成结算，再批量写入签到或道具；失败时逆序补偿。
  async function save(rows: DeerPipeTable[], changes: [number, number][]) {
    if (stopped) throw new Error("签到插件已卸载");
    const applied: [number, number][] = [];
    try {
      for (const [uid, amount] of [...changes].sort((a, b) => a[1] - b[1])) {
        if (!Number.isSafeInteger(uid) || uid <= 0 || !Number.isFinite(amount)) throw new Error('结算参数无效');
        if (!amount) continue;
        if (amount > 0) await ctx.monetary.gain(uid, amount, config.currency);
        else await ctx.monetary.cost(uid, -amount, config.currency);
        applied.push([uid, amount]);
      }
      await ctx.database.upsert('deerpipe', rows);
    } catch (error) {
      for (const [uid, amount] of applied.reverse()) {
        try {
          if (amount > 0) await ctx.monetary.cost(uid, amount, config.currency);
          else await ctx.monetary.gain(uid, -amount, config.currency);
        } catch (reason) {
          logger.error('签到结算回滚失败', uid, reason);
        }
      }
      throw error;
    }
  }

  async function getUserCurrency(uid: number) {
    const [data] = await ctx.database.get('monetary', { uid, currency: config.currency }, ['value']);
    return data?.value ?? 0;
  }

  async function lookupId(userId: string, session: Session<'id'>) {
    if (userId === session.userId) return session.user.id;
    const [binding] = await ctx.database.get('binding', { pid: userId, platform: session.platform });
    if (binding?.aid) return binding.aid;
    await session.send("未找到对应的用户记录，请让目标用户交互此指令。");
    return null;
  }

  function getCostTable(session: Session, targetId = session.userId): CostTable {
    const prices = config.special_cost;
    return prices?.[targetId] ?? prices?.[session.channelId] ?? config.cost;
  }

  return { serial, stop, loadRecord, checkIn, rollMonth, save, getUserCurrency, lookupId, getCostTable };
}
