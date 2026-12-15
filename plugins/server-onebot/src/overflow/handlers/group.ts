import { Context } from 'koishi'
import { BotFinder } from '../../bot-finder'
import {
  encodeChannelId,
  encodeStringId,
  decodeChannelId,
  decodeStringId,
  toSafeNumericId,
} from '../ids'
import { defaultEntityCache, extractMemberRole } from '../passive-reply-cache'
import { loggerError, logInfo } from '../../index'
import { ActionHandler, ClientState, GroupInfo, OneBotHandlerConfig, UserInfo } from '../../types'

function buildMemberInfo(fields: {
  groupId: number
  userId: number
  nickname?: string
  card?: string
  role?: 'owner' | 'admin' | 'member'
  joinTime?: number
  lastSentTime?: number
}): UserInfo {
  return {
    group_id: fields.groupId,
    user_id: fields.userId,
    nickname: String(fields.nickname ?? ''),
    card: String(fields.card ?? ''),
    sex: 'unknown',
    age: 0,
    area: '',
    level: '0',
    role: fields.role || 'member',
    title: '',
    join_time: Number(fields.joinTime) || 0,
    last_sent_time: Number(fields.lastSentTime) || 0,
    unfriendly: false,
    card_changeable: true,
    shut_up_timestamp: 0,
  }
}

export function createGroupHandlers(
  ctx: Context,
  config?: OneBotHandlerConfig,
  botFinder?: BotFinder,
): Record<string, ActionHandler> {
  const finder = botFinder || new BotFinder(ctx, true)
  const entityCache = config?.entityCache ?? defaultEntityCache

  const toNumericGroupId = async (groupId: string | number): Promise<number> => {
    const direct = toSafeNumericId(groupId, -1)
    if (direct > 0) return direct
    return await encodeChannelId(String(groupId ?? ''), ctx)
  }

  const toNumericUserId = async (userId: string | number): Promise<number> => {
    const direct = toSafeNumericId(userId, -1)
    if (direct > 0) return direct
    return await encodeStringId(String(userId ?? ''), ctx)
  }

  const safeFindBot = async (params: any, clientState: ClientState) => {
    try {
      return await finder.findBot(params, clientState)
    } catch (error) {
      logInfo('BotFinder fallback in group handler: %s', error instanceof Error ? error.message : String(error))
      return ctx.bots[0] || null
    }
  }

  const collectKnownGroupIds = async (): Promise<Array<{ channelId: string; name?: string }>> => {
    const seen = new Map<string, string>()

    if (ctx.database && typeof ctx.database.get === 'function') {
      try {
        const channels = await ctx.database.get('channel', {})
        for (const channel of channels) {
          const guildId = channel.guildId || channel.id
          if (guildId && !seen.has(guildId)) {
            seen.set(guildId, '')
          }
        }
      } catch (error) {
        logInfo('Failed to query channel table for group list: %s', error instanceof Error ? error.message : String(error))
      }

      try {
        const bindingChannels = await ctx.database.get('bindingchannel', {})
        for (const row of bindingChannels) {
          if (row.channelId && !seen.has(row.channelId)) {
            seen.set(row.channelId, '')
          }
        }
      } catch (error) {
        logInfo('Failed to query bindingchannel table for group list: %s', error instanceof Error ? error.message : String(error))
      }
    }

    for (const cached of entityCache.getAllGroups()) {
      if (cached.channelId) {
        const existing = seen.get(cached.channelId)
        if (!existing) {
          seen.set(cached.channelId, cached.name || '')
        }
      }
    }

    return Array.from(seen.entries()).map(([channelId, name]) => ({ channelId, name }))
  }

  const getGroupInfoLogic = async (groupId: string | number, params: any, clientState: ClientState) => {
    const numericGroupId = await toNumericGroupId(groupId)
    const realChannelId = await decodeChannelId(groupId, ctx)
    const cachedGroup = realChannelId ? entityCache.getGroup(realChannelId) : undefined
    const fallbackName = String(cachedGroup?.name || config?.groupname || `${numericGroupId}`)

    try {
      const bot = await safeFindBot(params, clientState)
      if (!bot) {
        return {
          id: numericGroupId,
          name: fallbackName,
          member_count: 0,
          max_member_count: 0,
        }
      }

      if (!realChannelId) {
        loggerError('Failed to decode channel ID %s', groupId)
        return {
          id: numericGroupId,
          name: fallbackName,
          member_count: 0,
          max_member_count: 0,
        }
      }

      if (typeof bot.getGuild === 'function') {
        const guild = await bot.getGuild(realChannelId)
        return {
          id: numericGroupId,
          name: String(guild?.name || cachedGroup?.name || config?.groupname || `${numericGroupId}`),
          member_count: (guild && 'memberCount' in guild) ? (Number((guild as any).memberCount) || 0) : 0,
          max_member_count: (guild && 'maxMemberCount' in guild) ? (Number((guild as any).maxMemberCount) || 0) : 0,
        }
      }

      logInfo('Bot %s (platform: %s) does not have getGuild method', bot.selfId, bot.platform)
      return {
        id: numericGroupId,
        name: fallbackName,
        member_count: 0,
        max_member_count: 0,
      }
    } catch (error) {
      loggerError(
        'Failed to get group/guild info for %s: %s',
        groupId,
        error instanceof Error ? error.message : String(error),
      )
      if (error instanceof Error && error.stack) {
        logInfo('[onebot:get-group-info-stack] %s', error.stack)
      }

      return {
        id: numericGroupId,
        name: fallbackName,
        member_count: 0,
        max_member_count: 0,
      }
    }
  }

  return {
    get_group_info: async (params: {
      group_id: string | number
      no_cache?: boolean
    }, clientState: ClientState) => {
      const groupInfo = await getGroupInfoLogic(params.group_id, params, clientState)
      return {
        group_id: groupInfo.id,
        group_name: String(groupInfo.name || ''),
        member_count: Number(groupInfo.member_count) || 0,
        max_member_count: Number(groupInfo.max_member_count) || 0,
      } as GroupInfo
    },

    get_group_list: async (params: {
      no_cache?: boolean
    }, clientState: ClientState) => {
      try {
        const knownGroups = await collectKnownGroupIds()
        const groups: GroupInfo[] = []

        for (const item of knownGroups) {
          const encodedId = await encodeChannelId(item.channelId, ctx)
          groups.push({
            group_id: encodedId,
            group_name: String(item.name || config?.groupname || 'koishi-channel'),
            member_count: 0,
            max_member_count: 0,
          } as GroupInfo)
        }

        logInfo('Retrieved %d groups for get_group_list', groups.length)
        return groups
      } catch (error) {
        loggerError('Failed to get group list: %s', error instanceof Error ? error.message : String(error))
        return []
      }
    },

    get_guild_info: async (params: {
      guild_id: string | number
      no_cache?: boolean
    }, clientState: ClientState) => {
      const groupInfo = await getGroupInfoLogic(params.guild_id, params, clientState)
      return {
        guild_id: groupInfo.id,
        guild_name: String(groupInfo.name || ''),
      }
    },

    get_guild_channel_list: async (params: {
      no_cache?: boolean
    }, clientState: ClientState) => {
      try {
        const knownGroups = await collectKnownGroupIds()
        const guilds: Array<{ guild_id: number; guild_name: string }> = []

        for (const item of knownGroups) {
          const encodedId = await encodeChannelId(item.channelId, ctx)
          guilds.push({
            guild_id: encodedId,
            guild_name: String(item.name || config?.groupname || 'koishi-channel'),
          })
        }

        logInfo('Retrieved %d guilds for get_guild_channel_list', guilds.length)
        return guilds
      } catch (error) {
        loggerError('Failed to get guild channel list: %s', error instanceof Error ? error.message : String(error))
        return []
      }
    },

    get_guild_list: async (params: {
      no_cache?: boolean
    }, clientState: ClientState) => {
      try {
        const knownGroups = await collectKnownGroupIds()
        const guilds: Array<{ guild_id: number; guild_name: string }> = []

        for (const item of knownGroups) {
          const encodedId = await encodeChannelId(item.channelId, ctx)
          guilds.push({
            guild_id: encodedId,
            guild_name: String(item.name || config?.groupname || 'koishi-channel'),
          })
        }

        logInfo('Retrieved %d guilds for get_guild_list', guilds.length)
        return guilds
      } catch (error) {
        loggerError('Failed to get guild list: %s', error instanceof Error ? error.message : String(error))
        return []
      }
    },

    get_group_member_info: async (params: {
      group_id: string | number
      user_id: string | number
      no_cache?: boolean
    }, clientState: ClientState) => {
      const numericGroupId = await toNumericGroupId(params.group_id)
      const numericUserId = await toNumericUserId(params.user_id)
      const realChannelId = await decodeChannelId(params.group_id, ctx)
      const realUserId = await decodeStringId(params.user_id, ctx)

      const cachedMember = realChannelId && realUserId
        ? entityCache.getMember(realChannelId, realUserId)
        : undefined
      const cachedUser = realUserId ? entityCache.getUser(realUserId) : undefined

      const makeFallback = () => buildMemberInfo({
        groupId: numericGroupId,
        userId: numericUserId,
        nickname: cachedMember?.nickname || cachedUser?.nickname || String(numericUserId),
        card: cachedMember?.card || '',
        role: cachedMember?.role || 'member',
        lastSentTime: cachedMember?.lastSentTime || 0,
      })

      const bot = await safeFindBot(params, clientState)
      if (!bot || typeof bot.getGuildMember !== 'function' || !realChannelId || !realUserId) {
        if (bot && typeof bot.getGuildMember !== 'function') {
          logInfo(
            'Bot %s (platform: %s) does not have getGuildMember method, returning cached/default member info',
            bot.selfId,
            bot.platform,
          )
        }
        return makeFallback()
      }

      try {
        const member = await bot.getGuildMember(realChannelId, realUserId)
        const resolvedUserId = member?.user?.id
          ? await encodeStringId(String(member.user.id), ctx)
          : numericUserId
        return buildMemberInfo({
          groupId: numericGroupId,
          userId: resolvedUserId,
          nickname: member?.user?.name || (member as any)?.name || cachedMember?.nickname || String(resolvedUserId),
          card: member?.nick || cachedMember?.card || '',
          role: extractMemberRole(member?.roles),
          joinTime: member?.joinedAt ? Math.floor(member.joinedAt / 1000) : 0,
          lastSentTime: cachedMember?.lastSentTime || 0,
        })
      } catch (error) {
        loggerError(
          'Failed to get member info for user %s in group %s (bot: %s): %s',
          params.user_id,
          params.group_id,
          bot.selfId,
          error instanceof Error ? error.message : String(error),
        )
        if (error instanceof Error && error.stack) {
          logInfo('[onebot:get-group-member-info-stack] %s', error.stack)
        }
        return makeFallback()
      }
    },

    get_group_member_list: async (params: {
      group_id: string | number
      no_cache?: boolean
    }, clientState: ClientState) => {
      const numericGroupId = await toNumericGroupId(params.group_id)
      const realChannelId = await decodeChannelId(params.group_id, ctx)

      const buildCachedMemberList = async (): Promise<UserInfo[]> => {
        if (!realChannelId) return []
        const cachedMembers = entityCache.getGroupMembers(realChannelId)
        const list: UserInfo[] = []
        for (const cached of cachedMembers) {
          const encodedUserId = await encodeStringId(cached.userId, ctx)
          list.push(buildMemberInfo({
            groupId: numericGroupId,
            userId: encodedUserId,
            nickname: cached.nickname,
            card: cached.card,
            role: cached.role,
            lastSentTime: cached.lastSentTime,
          }))
        }
        return list
      }

      const bot = await safeFindBot(params, clientState)
      if (!bot || typeof bot.getGuildMemberList !== 'function' || !realChannelId) {
        if (bot && typeof bot.getGuildMemberList !== 'function') {
          logInfo(
            'Bot %s (platform: %s) does not have getGuildMemberList method, falling back to cached members',
            bot.selfId,
            bot.platform,
          )
        }
        return await buildCachedMemberList()
      }

      try {
        const members = await bot.getGuildMemberList(realChannelId)
        const rawList = Array.isArray(members?.data) ? members.data : []
        const memberList: UserInfo[] = []

        for (const member of rawList) {
          const encodedUserId = await encodeStringId(String(member?.user?.id || ''), ctx)
          memberList.push(buildMemberInfo({
            groupId: numericGroupId,
            userId: encodedUserId,
            nickname: member?.user?.name || (member as any)?.name || '',
            card: member?.nick || '',
            role: extractMemberRole(member?.roles),
            joinTime: member?.joinedAt ? Math.floor(member.joinedAt / 1000) : 0,
          }))
        }

        logInfo('Retrieved %d members for group %s', memberList.length, params.group_id)
        return memberList
      } catch (error) {
        loggerError(
          'Failed to get member list for group %s (bot: %s): %s',
          params.group_id,
          bot.selfId,
          error instanceof Error ? error.message : String(error),
        )
        if (error instanceof Error && error.stack) {
          logInfo('[onebot:get-group-member-list-stack] %s', error.stack)
        }
        return await buildCachedMemberList()
      }
    },

    set_group_kick: async (params: {
      group_id: string | number
      user_id: string | number
      reject_add_request?: boolean
    }, clientState: ClientState) => {
      const bot = await finder.findBot(params, clientState)
      if (!bot) {
        throw new Error('Bot not found')
      }

      const realGroupId = await decodeChannelId(params.group_id, ctx)
      const realUserId = await decodeStringId(params.user_id, ctx)
      try {
        await bot.kickGuildMember(realGroupId, realUserId)
        return {}
      } catch {
        throw new Error('Failed to kick member')
      }
    },

    set_group_ban: async (params: {
      group_id: string | number
      user_id: string | number
      duration?: number
    }, clientState: ClientState) => {
      const bot = await finder.findBot(params, clientState)
      if (!bot) {
        throw new Error('Bot not found')
      }

      const realGroupId = await decodeChannelId(params.group_id, ctx)
      const realUserId = await decodeStringId(params.user_id, ctx)
      try {
        await bot.muteGuildMember(realGroupId, realUserId, (params.duration || 0) * 1000)
        return {}
      } catch {
        throw new Error('Failed to mute member')
      }
    },

    set_group_whole_ban: async (params: {
      group_id: string | number
      enable?: boolean
    }, clientState: ClientState) => {
      await safeFindBot(params, clientState)
      return {}
    },

    set_group_admin: async (params: {
      group_id: string | number
      user_id: string | number
      enable?: boolean
    }, clientState: ClientState) => {
      await safeFindBot(params, clientState)
      return {}
    },

    set_group_card: async (params: {
      group_id: string | number
      user_id: string | number
      card?: string
    }, clientState: ClientState) => {
      await safeFindBot(params, clientState)
      return {}
    },

    set_group_leave: async (params: {
      group_id: string | number
      is_dismiss?: boolean
    }, clientState: ClientState) => {
      const bot = await finder.findBot(params, clientState)
      if (!bot) {
        throw new Error('Bot not found')
      }

      const realGroupId = await decodeChannelId(params.group_id, ctx)
      try {
        if ('leaveGuild' in bot && typeof (bot as any).leaveGuild === 'function') {
          await (bot as any).leaveGuild(realGroupId)
        } else {
          throw new Error('leaveGuild method not available')
        }
        return {}
      } catch {
        throw new Error('Failed to leave group')
      }
    },

    set_group_special_title: async (params: {
      group_id: string | number
      user_id: string | number
      special_title?: string
      duration?: number
    }, clientState: ClientState) => {
      await safeFindBot(params, clientState)
      return {}
    },

    set_group_add_request: async (params: {
      flag: string
      sub_type: 'add' | 'invite'
      approve: boolean
      reason?: string
    }, clientState: ClientState) => {
      const bot = await safeFindBot(params, clientState)
      if (bot && typeof (bot as any).handleGuildMemberRequest === 'function') {
        try {
          await (bot as any).handleGuildMemberRequest(params.flag, params.approve, params.reason)
        } catch (error) {
          loggerError('Failed to handle group add request: %s', error instanceof Error ? error.message : String(error))
        }
      }
      return {}
    },

    get_group_honor_info: async (params: {
      group_id: string | number
      type: string
    }, clientState: ClientState) => {
      await safeFindBot(params, clientState)
      const numericGroupId = await toNumericGroupId(params.group_id)
      return {
        group_id: numericGroupId,
        current_talkative: null,
        talkative_list: [],
        performer_list: [],
        legend_list: [],
        strong_newbie_list: [],
        emotion_list: [],
      }
    },

    get_group_system_msg: async (params: {}, clientState: ClientState) => {
      await safeFindBot(params, clientState)
      return {
        invited_requests: [],
        join_requests: [],
      }
    },

    get_group_at_all_remain: async (params: {
      group_id: string | number
    }, clientState: ClientState) => {
      await safeFindBot(params, clientState)
      return {
        can_at_all: true,
        remain_at_all_count_for_group: 10,
        remain_at_all_count_for_uin: 5,
      }
    },
  }
}
