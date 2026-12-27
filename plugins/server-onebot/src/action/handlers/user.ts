import type { Context, Universal } from 'koishi'
import { requireNative } from '../native'
import { requireBot } from '../../bot-finder'
import { logInfo } from '../../index'
import { encodeStringId, normalizeSelfId, resolveIdentity } from '../../overflow/ids'
import { defaultEntityCache } from '../../overflow/passive-reply-cache'
import { defaultMessageIdMapper } from '../../overflow/message-id-mapper'
import type { ActionHandler, FriendInfo, OneBotHandlerConfig } from '../../types'

export function createUserHandlers(ctx: Context, config?: OneBotHandlerConfig): Record<string, ActionHandler> {
  const cache = config?.entityCache ?? defaultEntityCache
  const mapper = config?.messageIdMapper ?? defaultMessageIdMapper

  return {
    get_login_info: async (_, client) => ({
      user_id: normalizeSelfId(config?.selfId || client.selfId),
      nickname: config?.selfname || 'Bot of Koishi',
    }),

    get_stranger_info: async params => {
      if (config?.selfId && String(params.user_id) === config.selfId) {
        return { user_id: Number(config.selfId), nickname: config.selfname || 'Bot of Koishi', sex: 'unknown', age: 0 }
      }
      const route = await resolveIdentity(ctx, 'user', params.user_id)
      const bot = requireBot(ctx, route)
      let user: Universal.User
      try {
        user = await bot.getUser?.(route.rawId)
      } catch (error) {
        logInfo('Using cached user details: %s', error)
      }
      return {
        user_id: Number(route.numeric),
        nickname: user?.name || user?.nick || cache.getUser(route, route.rawId)?.nickname || route.numeric,
        sex: 'unknown', age: 0,
      }
    },

    get_friend_list: async () => {
      const result: FriendInfo[] = []
      for (const bot of ctx.bots) {
        let friends: Universal.Friend[]
        try {
          friends = (await bot.getFriendList?.())?.data
        } catch (error) {
          logInfo('Friend list unavailable: %s', error)
        }
        for (const friend of friends || []) {
          const user = friend.user ?? (friend as Universal.User & { userId?: string })
          const id = user.id || ('userId' in user && String(user.userId))
          if (!id) continue
          const nickname = user.name || user.nick || ''
          const user_id = await encodeStringId(id, ctx, { platform: bot.platform, selfId: bot.selfId })
          result.push({ user_id, nickname, remark: friend.nick || nickname })
        }
      }
      return result
    },

    set_friend_add_request: async params => {
      const { bot, id } = mapper.resolveRequest(ctx, params.flag, 'friend')
      await bot.handleFriendRequest(id, params.approve, params.remark)
      return {}
    },
    delete_friend: async params => {
      const route = await resolveIdentity(ctx, 'user', params.user_id)
      await requireNative(requireBot(ctx, route), 'deleteFriend')(route.rawId)
      return {}
    },
    send_like: async params => {
      const route = await resolveIdentity(ctx, 'user', params.user_id)
      await requireNative(requireBot(ctx, route), 'sendLike')(route.rawId, params.times ?? 1)
      return {}
    },
  }
}
