import type { Context, Universal } from 'koishi'
import { requireNative } from '../native'
import { requireBot, sameBot } from '../../bot-finder'
import { conversationKey, decodeStringId, encodeChannelId, encodeStringId, resolveIdentity } from '../../overflow/ids'
import { defaultMessageIdMapper } from '../../overflow/message-id-mapper'
import { defaultEntityCache, extractMemberRole } from '../../overflow/passive-reply-cache'
import { logInfo } from '../../index'
import type { ActionHandler, GroupInfo, OneBotHandlerConfig, UserInfo } from '../../types'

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

export function createGroupHandlers(ctx: Context, config?: OneBotHandlerConfig): Record<string, ActionHandler> {
  const cache = config?.entityCache ?? defaultEntityCache
  const mapper = config?.messageIdMapper ?? defaultMessageIdMapper

  async function group(id: number | string) {
    const route = await resolveIdentity(ctx, 'channel', id)
    return { route, bot: requireBot(ctx, route), guildId: route.guildId || route.rawId }
  }

  async function member(params: { group_id: number | string, user_id: number | string }) {
    const target = await group(params.group_id)
    const userId = await decodeStringId(params.user_id, ctx, target.route)
    return { ...target, userId }
  }

  async function groupInfo(id: number | string): Promise<GroupInfo> {
    const { route, bot, guildId } = await group(id)
    let guild: Universal.Guild & { memberCount?: number, maxMemberCount?: number }
    try {
      guild = await bot.getGuild?.(guildId)
    } catch (error) {
      logInfo('Using cached group details: %s', error)
    }
    return {
      group_id: Number(id),
      group_name: cache.getGroup(route)?.name || guild?.name || config?.groupname || String(id),
      member_count: Number(guild?.memberCount) || 0,
      max_member_count: Number(guild?.maxMemberCount) || 0,
    }
  }

  async function groups(): Promise<GroupInfo[]> {
    const result = new Map<string, GroupInfo>()
    const [known, channels] = await Promise.all([
      ctx.database.get('onebot_identity', { kind: 'channel' }),
      ctx.database.get('channel', {}),
    ])
    const fallback = config?.groupname || 'koishi-channel'
    for (const route of known) {
      if (!ctx.bots.some(bot => sameBot(bot, route))) continue
      result.set(conversationKey(route), {
        group_id: Number(route.numeric), group_name: cache.getGroup(route)?.name || fallback,
        member_count: 0, max_member_count: 0,
      })
    }
    // Include assigned guild channels even before the bridge receives its first message.
    for (const channel of channels) {
      if (!channel.guildId || !channel.assignee) continue
      const route = {
        platform: channel.platform, selfId: channel.assignee,
        guildId: channel.guildId, channelId: channel.id,
      }
      const key = conversationKey(route)
      if (result.has(key) || !ctx.bots.some(bot => sameBot(bot, route))) continue
      result.set(key, {
        group_id: await encodeChannelId(channel.id, ctx, route), group_name: fallback,
        member_count: 0, max_member_count: 0,
      })
    }
    return Array.from(result.values())
  }

  async function guilds() {
    return (await groups()).map(g => ({ guild_id: g.group_id, guild_name: g.group_name }))
  }

  return {
    get_group_info: params => groupInfo(params.group_id),
    get_group_list: groups,
    get_guild_info: async params => {
      const info = await groupInfo(params.guild_id)
      return { guild_id: info.group_id, guild_name: info.group_name }
    },
    get_guild_list: guilds,
    get_guild_channel_list: guilds,

    get_group_member_info: async params => {
      const { route, bot, guildId } = await group(params.group_id)
      const self = config?.selfId && String(params.user_id) === config.selfId
      const userId = self ? route.selfId : await decodeStringId(params.user_id, ctx, route)
      const cached = cache.getMember(route, userId)
      let data: Universal.GuildMember
      try {
        data = await bot.getGuildMember?.(guildId, userId)
      } catch (error) {
        logInfo('Using cached member details: %s', error)
      }
      return buildMemberInfo({
        groupId: Number(params.group_id), userId: Number(params.user_id),
        nickname: data?.user?.name || data?.name || cached?.nickname
          || cache.getUser(route, userId)?.nickname || (self && config.selfname) || String(params.user_id),
        card: data?.nick || cached?.card,
        role: data?.roles ? extractMemberRole(data.roles) : cached?.role,
        joinTime: data?.joinedAt ? Math.floor(data.joinedAt / 1000) : 0,
        lastSentTime: cached?.lastSentTime,
      })
    },

    get_group_member_list: async params => {
      const { route, bot, guildId } = await group(params.group_id)
      let members: Universal.GuildMember[]
      try {
        members = (await bot.getGuildMemberList?.(guildId))?.data
      } catch (error) {
        logInfo('Using cached members: %s', error)
      }
      const result: UserInfo[] = []
      if (members) {
        for (const item of members) {
          if (!item.user?.id) continue
          result.push(buildMemberInfo({
            groupId: Number(params.group_id),
            userId: config?.selfId && item.user.id === bot.selfId
              ? Number(config.selfId) : await encodeStringId(item.user.id, ctx, route),
            nickname: item.user.name || item.name, card: item.nick, role: extractMemberRole(item.roles),
            joinTime: item.joinedAt ? Math.floor(item.joinedAt / 1000) : 0,
          }))
        }
      } else {
        for (const item of cache.getGroupMembers(route)) {
          result.push(buildMemberInfo({
            ...item, groupId: Number(params.group_id), userId: await encodeStringId(item.userId, ctx, route),
          }))
        }
      }
      return result
    },

    set_group_kick: async params => {
      const { bot, guildId, userId } = await member(params)
      await bot.kickGuildMember(guildId, userId, params.reject_add_request)
      return {}
    },
    set_group_ban: async params => {
      const { bot, guildId, userId } = await member(params)
      await bot.muteGuildMember(guildId, userId, (params.duration ?? 1800) * 1000)
      return {}
    },
    set_group_leave: async params => {
      const { bot, guildId } = await group(params.group_id)
      if (!('leaveGuild' in bot) || typeof bot.leaveGuild !== 'function') throw new Error('leaveGuild unavailable')
      await bot.leaveGuild(guildId)
      return {}
    },
    set_group_add_request: async params => {
      const { bot, id } = mapper.resolveRequest(ctx, params.flag, 'group')
      await bot.handleGuildMemberRequest(id, params.approve, params.reason)
      return {}
    },
    set_group_whole_ban: async params => {
      const { bot, guildId } = await group(params.group_id)
      await requireNative(bot, 'setGroupWholeBan')(guildId, params.enable ?? true)
      return {}
    },
    set_group_admin: async params => {
      const { bot, guildId, userId } = await member(params)
      await requireNative(bot, 'setGroupAdmin')(guildId, userId, params.enable ?? true)
      return {}
    },
    set_group_card: async params => {
      const { bot, guildId, userId } = await member(params)
      await requireNative(bot, 'setGroupCard')(guildId, userId, params.card ?? '')
      return {}
    },
    set_group_special_title: async params => {
      const { bot, guildId, userId } = await member(params)
      await requireNative(bot, 'setGroupSpecialTitle')(guildId, userId, params.special_title ?? '', params.duration ?? -1)
      return {}
    },
  }
}
