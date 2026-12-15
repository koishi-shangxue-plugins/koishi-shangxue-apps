import { ActionHandler, ClientState, UserInfo, FriendInfo, OneBotHandlerConfig } from '../../types'
import { logInfo, loggerError } from '../../index'
import { BotFinder } from '../../bot-finder'
import {
  decodeStringId,
  encodeStringId,
  normalizeSelfId,
  toSafeNumericId,
} from '../ids'
import { defaultEntityCache } from '../passive-reply-cache'
import { Context } from 'koishi'

export function createUserHandlers(
  ctx: Context,
  config?: OneBotHandlerConfig,
  botFinder?: BotFinder,
): Record<string, ActionHandler> {
  const finder = botFinder || new BotFinder(ctx, true)
  const entityCache = config?.entityCache ?? defaultEntityCache
  const defaultNickname = config?.selfname

  const safeFindBot = async (params: any, clientState: ClientState) => {
    try {
      return await finder.findBot(params, clientState)
    } catch (error) {
      logInfo('BotFinder fallback in user handler: %s', error instanceof Error ? error.message : String(error))
      return ctx.bots[0] || null
    }
  }

  return {
    get_login_info: async (params: {}, clientState: ClientState) => {
      const bot = clientState?.selfId
        ? ctx.bots.find(item => item.selfId === clientState.selfId)
        : ctx.bots[0]
      const rawUserId = config?.selfId || bot?.selfId || clientState?.selfId || '0'
      const nickname = String(bot?.user?.name || defaultNickname || 'Bot of Koishi')

      return {
        user_id: normalizeSelfId(rawUserId),
        nickname,
      }
    },

    get_stranger_info: async (params: {
      user_id: string | number
      no_cache?: boolean
    }, clientState: ClientState) => {
      const directNumeric = toSafeNumericId(params.user_id, -1)
      const numericUserId = directNumeric > 0
        ? directNumeric
        : await encodeStringId(String(params.user_id ?? ''), ctx)
      const realUserId = await decodeStringId(params.user_id, ctx)
      const cachedUser = realUserId ? entityCache.getUser(realUserId) : undefined

      const makeFallback = (): UserInfo => ({
        user_id: numericUserId,
        nickname: String(cachedUser?.nickname || numericUserId),
        sex: 'unknown',
        age: 0,
      })

      const bot = await safeFindBot(params, clientState)
      if (!bot || typeof bot.getUser !== 'function' || !realUserId) {
        return makeFallback()
      }

      try {
        const user = await bot.getUser(realUserId)
        const encodedUserId = user?.id
          ? await encodeStringId(String(user.id), ctx)
          : numericUserId
        return {
          user_id: encodedUserId,
          nickname: String(user?.name || user?.nick || cachedUser?.nickname || ''),
          sex: 'unknown',
          age: 0,
        } as UserInfo
      } catch (error) {
        logInfo(
          'get_stranger_info fallback for user %s: %s',
          params.user_id,
          error instanceof Error ? error.message : String(error),
        )
        return makeFallback()
      }
    },

    get_friend_list: async (params: {}, clientState: ClientState) => {
      const bot = await safeFindBot(params, clientState)
      if (!bot || typeof bot.getFriendList !== 'function') {
        if (bot && typeof bot.getFriendList !== 'function') {
          logInfo(
            'Bot %s (platform: %s) does not have getFriendList method, returning empty array',
            bot.selfId,
            bot.platform,
          )
        }
        return []
      }

      try {
        const friends = await bot.getFriendList()
        const rawList = Array.isArray(friends?.data) ? friends.data : []
        const result: FriendInfo[] = []
        for (const friend of rawList) {
          const friendId = 'id' in friend ? (friend as any).id : ('userId' in friend ? (friend as any).userId : '')
          const friendName = 'name' in friend ? String((friend as any).name || '') : ''
          const friendNick = 'nick' in friend ? String((friend as any).nick || '') : ''
          const encodedUserId = await encodeStringId(String(friendId || ''), ctx)
          result.push({
            user_id: encodedUserId,
            nickname: friendName || friendNick || '',
            remark: friendName || friendNick || '',
          })
        }
        return result
      } catch (error) {
        loggerError(
          'Failed to get friend list (bot: %s): %s',
          bot.selfId,
          error instanceof Error ? error.message : String(error),
        )
        if (error instanceof Error && error.stack) {
          logInfo('[onebot:get-friend-list-stack] %s', error.stack)
        }
        return []
      }
    },

    delete_friend: async (params: {
      user_id: string | number
    }, clientState: ClientState) => {
      await safeFindBot(params, clientState)
      return {}
    },

    set_friend_add_request: async (params: {
      flag: string
      approve: boolean
      remark?: string
    }, clientState: ClientState) => {
      await safeFindBot(params, clientState)
      return {}
    },

    send_like: async (params: {
      user_id: string | number
      times?: number
    }, clientState: ClientState) => {
      await safeFindBot(params, clientState)
      return {}
    },

    get_unidirectional_friend_list: async (params: {}, clientState: ClientState) => {
      await safeFindBot(params, clientState)
      return []
    },

    delete_unidirectional_friend: async (params: {
      user_id: string | number
    }, clientState: ClientState) => {
      await safeFindBot(params, clientState)
      return {}
    },
  }
}
