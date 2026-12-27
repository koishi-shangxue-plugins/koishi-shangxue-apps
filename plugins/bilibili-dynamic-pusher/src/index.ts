import { Context, h, Schema, Universal } from 'koishi'

import type { DynamicEventData, LiveEventData } from 'koishi-plugin-adapter-bilibili-dm'
import path from 'node:path'
import { formatDynamicMessage, formatLiveMessage } from './format'
import { createQueue } from './queue'
import { matches, Subscriptions, type Destination } from './subscriptions'

export const name = 'bilibili-dynamic-pusher'

export const usage = `
---

此插件需要使用 adapter-bilibili-dm 实现接口


[➣点我前往插件市场安装](/market?keyword=adapter-bilibili-dm+email:1919892171@qq.com+email:2596628651@qq.com)

---

开启插件后，可以在其他平台（例如onebot）等支持主动消息的平台 使用指令订阅动态和直播推送。

## 功能特性

- 🔄 **动态推送**: 监听关注UP主的动态更新（视频、图片、专栏等）
- 🔴 **直播推送**: 监听关注UP主的直播状态变化（开播、下播、信息更新）
- 📋 **订阅管理**: 支持按频道订阅特定UP主

## 操作步骤

1. 使用【bili-push.测试】指令，测试能否正常推送。

2. 确保bot已经关注了对应的up主。

3. 触发【bili-push.订阅 123456789】以在某一频道订阅一个指定UID用户的动态和直播推送（可多次）。

4. 触发【bili-push.查看订阅】确定订阅列表

5. 更多操作请触发【bili-push】查看全部指令

---

本插件订阅数据存放于 ./data/bilibili-dynamic-pusher/subscriptionsv2.json 

---
`

// 订阅信息接口
export interface SubscriptionInfo {
  id: string // 唯一标识符
  selfId: string // 机器人ID
  channelId: string // 频道ID
  platform: string // 平台名称
  guildId?: string // 群组ID（如果有）
  subscribedUids: string[] // 订阅的UP主UID列表 (使用字符串避免精度问题)
  pushTypes: string[] // 推送的动态类型
  createTime: number // 创建时间
  updateTime: number // 更新时间
}

// 全局订阅数据结构
export interface GlobalSubscriptionData {
  subscribed: SubscriptionInfo[] // 所有订阅信息
  UPNames: Record<string, string> // UP主UID到名称的全局映射
}

// 定义动态类型的联合类型
type DynamicType =
  | '视频动态 (DYNAMIC_TYPE_AV)'
  | '图片动态 (DYNAMIC_TYPE_DRAW)'
  | '文字动态 (DYNAMIC_TYPE_WORD)'
  | '专栏动态 (DYNAMIC_TYPE_ARTICLE)'
  | '直播动态 (DYNAMIC_TYPE_LIVE_RCMD)'
  | '转发动态 (DYNAMIC_TYPE_FORWARD)'
  | '番剧动态 (DYNAMIC_TYPE_PGC)'
  | '合集动态 (DYNAMIC_TYPE_UGC_SEASON)'

export interface Config {
  queueLimit: number
  pushLifetime: number
  maxRetries: number
  debugLogging: boolean
  // 是否启用自动推送
  enableAutoPush: boolean
  // 推送的动态类型过滤
  pushTypes: DynamicType[]
  // 消息模板设置
  messageTemplate: {
    // 是否显示封面图
    showCover: boolean
    // 是否显示完整文本
    showFullText: boolean
    // 文本截断长度
    textLimit: number
  }
}

export const Config: Schema<Config> = Schema.intersect([
  // 兼容旧配置，显式填写的新开关优先。
  Schema.transform(Schema.object({ loggerinfo: Schema.boolean(), debugLogging: Schema.boolean() }),
    (data): { debugLogging?: boolean } => data.debugLogging == null && data.loggerinfo != null ? { debugLogging: data.loggerinfo } : {}, true).hidden(),
  Schema.object({
    enableAutoPush: Schema.boolean().default(true).description('启用自动推送'),
    queueLimit: Schema.number().min(1).max(2000).step(1).default(256).description('单个机器人最多等待推送的条数，满时保留已排队的推送'),
    pushLifetime: Schema.number().min(1).max(1440).step(1).default(10).description('推送有效期（分钟），机器人离线时最多等待至过期'),
    maxRetries: Schema.number().min(0).max(5).step(1).default(2).description('发送失败后的重试次数，离线等待不消耗次数'),
    debugLogging: Schema.boolean().default(false).description('输出推送队列调试日志'),
    pushTypes: Schema.array(Schema.union([
      Schema.const('视频动态 (DYNAMIC_TYPE_AV)' as const),
      Schema.const('图片动态 (DYNAMIC_TYPE_DRAW)' as const),
      Schema.const('文字动态 (DYNAMIC_TYPE_WORD)' as const),
      Schema.const('专栏动态 (DYNAMIC_TYPE_ARTICLE)' as const),
      Schema.const('直播动态 (DYNAMIC_TYPE_LIVE_RCMD)' as const),
      Schema.const('转发动态 (DYNAMIC_TYPE_FORWARD)' as const),
      Schema.const('番剧动态 (DYNAMIC_TYPE_PGC)' as const),
      Schema.const('合集动态 (DYNAMIC_TYPE_UGC_SEASON)' as const)
    ])).role('checkbox').default([
      "视频动态 (DYNAMIC_TYPE_AV)",
      "图片动态 (DYNAMIC_TYPE_DRAW)",
      "文字动态 (DYNAMIC_TYPE_WORD)",
      "专栏动态 (DYNAMIC_TYPE_ARTICLE)",
      "直播动态 (DYNAMIC_TYPE_LIVE_RCMD)"
    ] as DynamicType[]).description('推送的动态类型'),
    messageTemplate: Schema.object({
      showCover: Schema.boolean().default(true).description('显示封面图'),
      showFullText: Schema.boolean().default(false).description('显示完整文本'),
      textLimit: Schema.number().min(50).max(500).default(200).description('文本截断长度')
    }).description('消息模板设置')
  }),
])

function biliFailure(error: unknown) {
  if (error && typeof error === 'object') {
    const biliCode = 'biliCode' in error ? error.biliCode : undefined
    if ('message' in error) return { biliCode, message: String(error.message) }
    return { biliCode, message: '请求失败' }
  }
  return { biliCode: undefined, message: String(error) }
}

export function apply(ctx: Context, config: Config) {
  const store = new Subscriptions(path.resolve(ctx.baseDir, 'data', name, 'subscriptionsv2.json'))
  let disposed = false
  ctx.on('dispose', () => {
    disposed = true
    return store.dispose()
  })

  ctx.on('ready', async () => {
    try {
      await store.load()
    } catch (error) {
      ctx.logger.error('加载订阅数据失败，保留原文件并停止推送', error)
      return
    }
    if (disposed) return

    const actualPushTypes = config.pushTypes.map(type => type.match(/\(([^)]+)\)/)?.[1] ?? type)

    function onlineBot({ platform, selfId }: Destination) {
      return ctx.bots.find(b => b.platform === platform && (b.selfId === selfId || b.user?.id === selfId)
        && b.status === Universal.Status.ONLINE)
    }

    async function sendToChannel(target: Destination, message: string, coverUrl?: string) {
      if (disposed || !target.channelId) return false
      const { platform, selfId, channelId } = target
      try {
        const bot = onlineBot(target)
        if (!bot) {
          ctx.logger.warn('推送机器人离线或未找到', platform, selfId)
          return false
        }
        const elements = [h.text(message)]
        if (coverUrl && config.messageTemplate.showCover) elements.unshift(h.image(coverUrl))
        const ids = channelId.startsWith('private:')
          ? await bot.sendPrivateMessage(channelId.slice('private:'.length), elements)
          : await bot.sendMessage(channelId, elements)
        if (!ids?.length) {
          ctx.logger.warn('推送未返回消息编号', channelId)
          return false
        }
        return true
      } catch (error) {
        ctx.logger.error('推送失败', channelId, error)
        return false
      }
    }

    if (config.enableAutoPush) {
      const enqueue = createQueue(ctx, store, config, {
        online: target => !!onlineBot(target),
        send: sendToChannel,
        warn: message => ctx.logger.warn(message),
        debug: message => { if (config.debugLogging) ctx.logger.info(message) },
      })
      ctx.on('bilibili/dynamic-update', (data: DynamicEventData) => {
        if (!actualPushTypes.includes(data.type)) return
        const { video, article, images, live } = data.content
        const cover = video?.cover || article?.covers?.[0] || images?.[0] || live?.cover
        const message = formatDynamicMessage(data, config)
        enqueue({
          uid: String(data.author.uid), type: data.type, cover, message,
          eventId: 'dynamic:' + (data.dynamicId || JSON.stringify([data.author.timestamp, message, cover])),
        })
      })
      ctx.on('bilibili/live-update', (data: LiveEventData) => {
        enqueue({
          uid: String(data.user.mid), message: formatLiveMessage(data), cover: data.user.face,
          eventId: JSON.stringify([data.type, data.room.room_id, data.room.title, data.room.jump_url]),
        })
      })
    }

    // 获取昵称不阻塞订阅的落盘，也不能覆盖期间发生的退订。
    async function resolveNames(uids: string[]) {
      const bot = ctx.bots.find(bot => bot.platform === 'bilibili')
      if (!bot) return
      const names: Record<string, string> = {}
      for (const uid of uids) {
        if (disposed) return
        if (store.data.UPNames[uid]) continue
        try {
          const info = await bot.internal.getUserInfo(uid)
          if (info?.name) names[uid] = info.name
        } catch {
          // 昵称可在下次查询时补齐。
        }
      }
      if (!disposed && Object.keys(names).length) {
        await store.update(next => {
          Object.assign(next.UPNames, names)
          return true
        }).catch(error => ctx.logger.warn('缓存昵称失败', error))
      }
    }

    // 注册命令
    ctx.command('bili-push', 'Bilibili 动态推送管理')

    // 订阅UP主动态到当前频道
    ctx.command('bili-push.订阅 <uid:string>', '订阅UP主动态到当前频道')
      .action(async ({ session }, uid) => {
        if (!session?.channelId) return '无法获取会话信息'
        if (!uid) return '请提供UP主UID'

        if (!/^\d+$/.test(uid)) return 'UID格式错误，请提供纯数字的UID'
        const { platform, selfId, channelId, guildId } = session
        await store.update(next => {
          const now = Date.now()
          const current = next.subscribed.find(sub => matches(sub, session))
          if (current) {
            if (current.subscribedUids.includes(uid)) return false
            current.subscribedUids.push(uid)
            current.updateTime = now
          } else {
            next.subscribed.push({
              id: JSON.stringify([platform, selfId, channelId]),
              platform, selfId, channelId, guildId,
              createTime: now, updateTime: now,
              subscribedUids: [uid], pushTypes: actualPushTypes.slice(),
            })
          }
          return true
        })
        await resolveNames([uid])
        if (disposed || !store.find(session)?.subscribedUids.includes(uid)) return

        const displayName = store.data.UPNames[uid]
          ? `${store.data.UPNames[uid]}（${uid}）`
          : `UP主${uid}`

        return `已订阅UP主 ${displayName} 到当前频道`
      })

    // 取消订阅UP主动态
    ctx.command('bili-push.取消订阅 <uid:string>', '取消订阅UP主动态')
      .action(async ({ session }, uid) => {
        if (!session?.channelId) return '无法获取会话信息'
        if (!uid) return '请提供UP主UID'

        const removed = await store.update(next => {
          const current = next.subscribed.find(sub => matches(sub, session))
          if (!current?.subscribedUids.includes(uid)) return false
          current.subscribedUids = current.subscribedUids.filter(id => id !== uid)
          current.updateTime = Date.now()
          if (!current.subscribedUids.length) next.subscribed.splice(next.subscribed.indexOf(current), 1)
          return true
        })
        if (!removed) return '未找到该UP主的订阅'
        const name = store.data.UPNames[uid]
        return '已取消订阅UP主 ' + (name ? name + '（' + uid + '）' : uid) + ' 的动态'
      })

    // 查看当前频道的订阅列表
    ctx.command('bili-push.查看订阅', '查看当前频道的订阅列表')
      .action(async ({ session }) => {
        if (!session?.channelId) return '无法获取会话信息'

        await resolveNames(store.find(session)?.subscribedUids ?? [])
        const subscription = store.find(session)
        if (!subscription) return '当前频道没有订阅任何UP主的动态'

        let result = `当前频道订阅的UP主 (${subscription.subscribedUids.length}个):\n`
        subscription.subscribedUids.forEach((uid, index) => {
          const name = store.data.UPNames[uid] || `UP主${uid}`
          result += `${index + 1}. ${name}（${uid}）\n`
        })

        result += `\n推送类型: ${subscription.pushTypes.join(', ')}\n`
        result += `创建时间: ${new Date(subscription.createTime).toLocaleString()}\n`
        result += `更新时间: ${new Date(subscription.updateTime).toLocaleString()}`

        return result
      })

    // 删除当前频道的所有订阅
    ctx.command('bili-push.删除所有订阅', '删除当前频道的所有订阅', { authority: 4 })
      .action(async ({ session }) => {
        if (!session?.channelId) return '无法获取会话信息'

        const success = await store.update(next => {
          const index = next.subscribed.findIndex(sub => matches(sub, session))
          if (index < 0) return false
          next.subscribed.splice(index, 1)
          return true
        })

        return success ? '已删除当前频道的所有订阅' : '当前频道没有任何订阅'
      })

    // 测试推送功能
    ctx.command('bili-push.测试', '测试推送功能')
      .action(async ({ session }) => {
        if (!session?.channelId) return '无法获取会话信息'

        const testMessage = `🔔 测试推送消息\n⏰ ${new Date().toLocaleString()}\n💬 这是一条测试消息，用于验证推送功能是否正常工作。`

        const success = await sendToChannel(session, testMessage)

        return success ? '测试推送成功' : '测试推送失败，请查看日志'
      })

    // 关注UP主
    ctx.command('bili-push.关注 <uid:string>', '关注指定UID的UP主')
      .action(async ({ session }, uid) => {
        if (!session?.channelId) return '无法获取会话信息'
        if (!uid) return '请提供要关注的UP主UID'

        // 验证UID格式
        if (!/^\d+$/.test(uid)) {
          return 'UID格式错误，请提供纯数字的UID'
        }

        try {
          const bilibiliBot = ctx.bots.find(bot => bot.platform === 'bilibili')
          if (!bilibiliBot) {
            return '未找到 Bilibili 机器人实例'
          }

          await session.send(`正在关注UID为 ${uid} 的UP主...`)

          try {
            const success = await bilibiliBot.internal.followUser(uid)

            if (success) {
              return `✅ 成功关注UID为 ${uid} 的UP主`
            }
          } catch (reason) {
            const followError = biliFailure(reason)
            // 检查是否是已经关注的错误
            if (followError.biliCode === 22014) {
              return `ℹ️ 已经关注，无需重复关注`
            }

            // 其他错误
            ctx.logger.error('关注UP主失败:', followError)
            return `❌ 关注失败: ${followError.message}`
          }

        } catch (error) {
          ctx.logger.error('关注UP主失败:', error)
          return `关注失败: ${error instanceof Error ? error.message : String(error)}`
        }
      })

    // 取消关注UP主
    ctx.command('bili-push.取消关注 <uid:string>', '取消关注指定UID的UP主')
      .action(async ({ session }, uid) => {
        if (!session?.channelId) return '无法获取会话信息'
        if (!uid) return '请提供要取消关注的UP主UID'

        // 验证UID格式
        if (!/^\d+$/.test(uid)) {
          return 'UID格式错误，请提供纯数字的UID'
        }

        try {
          const bilibiliBot = ctx.bots.find(bot => bot.platform === 'bilibili')
          if (!bilibiliBot) {
            return '未找到 Bilibili 机器人实例'
          }

          await session.send(`正在取消关注UID为 ${uid} 的UP主...`)

          try {
            const success = await bilibiliBot.internal.unfollowUser(uid)

            if (success) {
              // 获取用户信息以显示用户名
              return `✅ 成功取消关注UID为 ${uid} 的UP主`
            }
          } catch (reason) {
            const unfollowError = biliFailure(reason)
            if (unfollowError.biliCode === 22015 || unfollowError.message.includes('未关注')) {
              return `ℹ️ 未关注该用户，无需取消关注`
            }

            // 其他错误
            ctx.logger.error('取消关注UP主失败:', unfollowError)
            return `❌ 取消关注失败: ${unfollowError.message}`
          }

        } catch (error) {
          ctx.logger.error('取消关注UP主失败:', error)
          return `取消关注失败: ${error instanceof Error ? error.message : String(error)}`
        }
      })

    // 查看直播监听状态
    ctx.command('bili-push.监听状态', '查看动态和直播监听状态')
      .action(async ({ session }) => {
        if (!session?.channelId) return '无法获取会话信息'

        try {
          const bilibiliBot = ctx.bots.find(bot => bot.platform === 'bilibili')
          if (!bilibiliBot) {
            return '未找到 Bilibili 机器人实例'
          }

          let result = `📊 监听状态信息:\n\n`

          // 动态监听状态
          const isDynamicPolling = bilibiliBot.internal.isPollingActive()
          result += `🔄 动态监听: ${isDynamicPolling ? '✅ 运行中' : '❌ 已停止'}\n`

          // 直播监听状态
          const isLivePolling = bilibiliBot.internal.isLivePollingActive()
          result += `🔴 直播监听: ${isLivePolling ? '✅ 运行中' : '❌ 已停止'}\n`

          // 当前直播摘要
          if (isLivePolling) {
            const liveSummary = bilibiliBot.internal.getCurrentLiveUsersSummary()
            result += `\n📺 当前直播数量: ${liveSummary.length}个\n`
            if (liveSummary.length > 0) {
              result += `最近更新: ${new Date(Math.max(...liveSummary.map((s: { timestamp: number }) => s.timestamp))).toLocaleString()}\n`
            }
          }

          // 订阅统计
          const totalSubs = store.data.subscribed.length
          const totalUids = store.data.subscribed.reduce((sum, sub) => sum + sub.subscribedUids.length, 0)
          result += `\n📋 订阅统计:\n`
          result += `  总订阅数: ${totalSubs}\n`
          result += `  总UP主数: ${totalUids}\n`

          return result

        } catch (error) {
          ctx.logger.error('获取监听状态失败:', error)
          return `获取状态失败: ${error instanceof Error ? error.message : String(error)}`
        }
      })

    ctx.logger.info(`[动态推送] 插件初始化完成，已加载 ${store.data.subscribed.length} 个订阅`)
  })
}
