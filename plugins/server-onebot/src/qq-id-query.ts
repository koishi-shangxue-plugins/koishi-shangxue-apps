import { h, type Context, type Session } from 'koishi'
import type { EntityCache } from './passive-reply-cache'
import { encodeChannelId } from './utils'

interface QQMention {
  id?: string
  member_openid?: string
  member_nickname?: string
  username?: string
  is_you?: boolean
  bot?: boolean
  scope?: string
}

interface QQGroupMessage {
  author?: { member_role?: string }
  mentions?: QQMention[]
}

function canQuery(session: Session, message?: QQGroupMessage) {
  // Only the sender's current QQ group role grants access.
  const role = message?.author?.member_role
  if (role != null) return role === 'admin' || role === 'owner'
  const roles = session.event.member?.roles ?? session.author?.roles
  return roles?.some(role => {
    const id = typeof role === 'string' ? role : role.id
    return id === 'admin' || id === 'owner'
  })
}

function displayName(...names: string[]) {
  const name = names.find(value => value?.trim())
  return name?.trim().replace(/[\r\n]+/g, ' ') || '未知'
}

export async function handleQQIdQuery(session: Session, ctx: Context, cache: EntityCache) {
  if (session.platform !== 'qq' || session.isDirect || !session.guildId) return
  // Koishi's stripped.content removes consecutive mentions, including the target.
  const parts = session.elements?.filter(el => el.type !== 'text' || el.attrs.content.trim())
  if (!parts?.length || parts[0].type !== 'at') return

  const message: QQGroupMessage = session.event._data?.d
  const mentions = message?.mentions ?? []
  const bot = session.bot as Session['bot'] & { selfOpenid?: string }
  const selfIds = new Set([session.selfId, bot.user?.id, bot.selfOpenid, mentions.find(m => m.is_you)?.id].filter(Boolean))
  if (!selfIds.has(parts[0].attrs.id)) return

  const args = parts.slice(1)
  const texts = args.filter(el => el.type === 'text')
  if (texts.length !== 1 || args.some(el => el.type !== 'text' && el.type !== 'at')) return
  const command = texts[0].attrs.content.trim().replace(/^\//, '')
  const targets = args.filter(el => el.type === 'at')
  const groupQuery = command === '群号' && !targets.length
  const memberQuery = command === '查询' && targets.length > 0
  if (!groupQuery && !memberQuery) return
  if (!canQuery(session, message)) return h.text('仅本群群主和管理员可以查询。')

  const groupId = session.guildId
  if (groupQuery) {
    let name = session.event.guild?.name || cache.getGroup(groupId)?.name
    if (!name && session.bot.getGuild) {
      try {
        name = (await session.bot.getGuild(groupId))?.name
      } catch {
        // Group info may be unavailable even when messages include the OpenID.
      }
    }
    const mappedId = await encodeChannelId(groupId, ctx)
    return h.text(`群名：${displayName(name)}\n群 OpenID：${groupId}\nOneBot 映射群号：${mappedId}`)
  }

  const { id, name } = targets[0].attrs
  const mention = mentions.find(m => m.id === id || m.member_openid === id)
  const openid = mention?.member_openid || id
  if (targets.length !== 1 || !id || targets[0].attrs.type === 'all' || selfIds.has(openid)
    || selfIds.has(id) || mention?.is_you || mention?.bot || mention?.scope === 'all') {
    return h.text('请只 @ 一位群成员，例如 @机器人 @成员 查询。')
  }
  const cached = cache.getMember(groupId, openid)
  const nickname = displayName(mention?.member_nickname, mention?.username, name, cached?.card,
    cached?.nickname !== openid ? cached?.nickname : undefined)
  return h.text(`名字：${nickname}\nOpenID：${openid}`)
}
