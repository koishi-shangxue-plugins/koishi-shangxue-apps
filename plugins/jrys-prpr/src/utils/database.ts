import type { Context } from 'koishi'
import { formatLocalDate } from './jrys'
import type { Config } from '../types'

// 同一用户的两种输出模式共用结算队列，跨群限制也在锁内判断。
export function createSignIn(ctx: Context, config: Config, stopped: () => boolean = () => false) {
  const pending = new Map<string, Promise<boolean>>()
  return async (userid: string, channelId: string, uid: number, now: Date) => {
    const day = formatLocalDate(now)
    const key = { userid, channelId }
    const previous = pending.get(userid)
    const task = (async () => {
      if (previous) await previous.catch(() => false)
      if (stopped()) return true
      if (!ctx.database && !config.enablecurrency) return false
      const records = await ctx.database.get('jrysprprdata', config.Repeated_signin_for_different_groups ? key : { userid })
      if (stopped()) return true
      if (records.some(row => row.lastSignIn >= day)) return true
      const current = records.find(row => row.channelId === channelId)
      const previousDay = current?.lastSignIn
      if (current) await ctx.database.set('jrysprprdata', key, { lastSignIn: day })
      else await ctx.database.create('jrysprprdata', { ...key, lastSignIn: day })
      try {
        const amount = config.maintenanceCostPerUnit
        if (config.enablecurrency && amount) {
          if (!Number.isSafeInteger(uid) || uid <= 0) throw new Error('未绑定内部用户')
          if (amount > 0) await ctx.monetary.gain(uid, amount, config.currency)
          else await ctx.monetary.cost(uid, -amount, config.currency)
        }
      } catch (error) {
        const reserved = { ...key, lastSignIn: day }
        if (current) await ctx.database.set('jrysprprdata', reserved, { lastSignIn: previousDay })
        else await ctx.database.remove('jrysprprdata', reserved)
        throw error
      }
      return false
    })()
    pending.set(userid, task)
    try {
      return await task
    } finally {
      if (pending.get(userid) === task) pending.delete(userid)
    }
  }
}
