import { h, type Context, type Session } from "koishi"
import {} from "koishi-plugin-monetary"
import type { Config } from "./config"
import type { AppLogger } from "./logger"

export interface Generation {
  signal: AbortSignal
  deliver(send: () => Promise<string[]>): Promise<boolean>
}

// 预检和结算使用同一个内部用户，平台账号不能作为 monetary 表的主键。
export async function monetaryId(session: Session): Promise<number> {
  const { id } = await session.observeUser(["id"])
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("未绑定内部用户")
  return id
}

export function createGenerationGuard(ctx: Context, config: Config, log: AppLogger) {
  const active = new Set<number>()
  const delivered = new Set<string>()
  const controller = new AbortController()
  const { signal } = controller
  const settlements = new Set<Promise<boolean>>()
  ctx.on("dispose", async () => {
    controller.abort()
    delivered.clear()
    active.clear()
    await Promise.allSettled(settlements)
  })

  async function balance(uid: number) {
    const [record] = await ctx.database.get("monetary", { uid, currency: config.currency }, ["value"])
    return record?.value ?? 0
  }

  return async (session: Session, run: (job: Generation) => Promise<void>) => {
    if (signal.aborted) return
    const cost = config.monetaryCommands ? -config.monetaryCost : 0
    const key = session.messageId && JSON.stringify([session.sid, session.channelId, session.userId, session.messageId])
    let uid: number | undefined
    if (cost !== 0) {
      if (!Number.isFinite(cost) || cost < 0 || !ctx.monetary || !ctx.database) {
        await session.send("货币服务或扣费配置不可用，无法结算。")
        return
      }
      try {
        uid = await monetaryId(session)
      } catch (error) {
        log.error("读取内部用户失败", error)
        if (!signal.aborted) await session.send("未能读取用户信息，请稍后重试。")
        return
      }
      if (signal.aborted || (key && delivered.has(key))) return
      if (active.has(uid)) {
        await session.send("已有生成任务正在进行，请等待完成后再试。")
        return
      }
      active.add(uid)
    }

    let settlement: Promise<boolean> | undefined
    const settle = async (send: () => Promise<string[]>) => {
      if (signal.aborted) return false
      const monetary = uid === undefined ? undefined : ctx.monetary
      if (uid !== undefined) {
        try {
          if (!monetary) throw new Error("货币服务不可用")
          await monetary.cost(uid, cost, config.currency)
        } catch (error) {
          log.error("生成任务扣款失败", error)
          if (!signal.aborted) await session.send("扣款失败，未发送生成结果。")
          return false
        }
      }
      try {
        signal.throwIfAborted()
        const ids = await send()
        if (!ids?.length) throw new Error("发送结果失败")
      } catch (error) {
        // 只有结果发送失败才补偿，后续余额提示失败不能触发退款。
        if (uid !== undefined) {
          try {
            await monetary.gain(uid, cost, config.currency)
          } catch (refund) {
            log.error("发送失败且退款失败，请核对账务", uid, session.messageId, refund)
            throw new Error("发送结果及退款失败，请联系管理员核对账务。")
          }
        }
        throw error
      }
      if (uid !== undefined && !signal.aborted) {
        if (key) {
          if (delivered.size >= 512) delivered.delete(delivered.values().next().value)
          delivered.add(key)
        }
        try {
          const value = await balance(uid)
          if (!signal.aborted) await session.send(h.text(session.text("commands." + config.basename + ".messages.currencyDeducted", [cost, config.currency, value])))
        } catch (error) {
          log.warn("余额提示发送失败", error)
        }
      }
      return true
    }

    try {
      if (uid !== undefined) {
        let value: number
        try {
          value = await balance(uid)
        } catch (error) {
          log.error("查询余额失败", error)
          if (!signal.aborted) await session.send("检查货币余额时出错，请稍后重试。")
          return
        }
        if (signal.aborted) return
        if (value < cost) {
          await session.send([h.quote(session.messageId), h.text(session.text("commands." + config.basename + ".messages.insufficientCurrency", [value, config.currency, cost]))])
          return
        }
      }
      await run({
        signal,
        deliver(send) {
          if (settlement) return settlement
          settlement = settle(send)
          settlements.add(settlement)
          const remove = () => settlements.delete(settlement)
          settlement.then(remove, remove)
          return settlement
        },
      })
    } finally {
      if (uid !== undefined) active.delete(uid)
    }
  }
}
