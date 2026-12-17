import { h, type Context, type Session } from 'koishi'
import { encodeChannelId, encodeStringId } from './ids'
import { EntityCache, extractMemberRole } from './passive-reply-cache'

function displayName(name?: string) {
  return name?.trim().replace(/[\r\n]+/g, ' ') || '未知'
}

export async function handleIdQuery(session: Session, ctx: Context, cache: EntityCache) {
  const channel = session.channelId || session.guildId
  if (session.isDirect || !channel) return
  const parts = session.elements?.filter(el => el.type !== 'text' || el.attrs.content?.trim())
  if (!parts?.length || parts[0].type !== 'at') return
  const selfIds = [session.selfId, session.bot.user?.id].filter(Boolean)
  if (!selfIds.includes(parts[0].attrs.id)) return

  const args = parts.slice(1)
  const texts = args.filter(el => el.type === 'text')
  if (texts.length !== 1 || args.some(el => el.type !== 'text' && el.type !== 'at')) return
  const command = texts[0].attrs.content.trim().replace(/^\//, '')
  const targets = args.filter(el => el.type === 'at')
  const groupQuery = command === '群号' && !targets.length
  if (!groupQuery && !(command === '查询' && targets.length)) return
  const roles = session.event.member?.roles ?? session.author?.roles
  if (extractMemberRole(roles) === 'member') return h.text('仅本群群主和管理员可以查询。')

  if (groupQuery) {
    let name = session.event.channel?.name || session.event.guild?.name || cache.getGroup(session)?.name
    if (!name && session.guildId && session.bot.getGuild) {
      try {
        name = (await session.bot.getGuild(session.guildId))?.name
      } catch {
        // Some adapters expose only the channel ID.
      }
    }
    const mapped = await encodeChannelId(channel, ctx, session)
    return h.text(`群名：${displayName(name)}\n频道 ID：${channel}\nOneBot 映射群号：${mapped}`)
  }

  const { id, name, type } = targets[0].attrs
  if (targets.length !== 1 || !id || type === 'all' || selfIds.includes(id)) {
    return h.text('请只 @ 一位群成员，例如 @机器人 @成员 查询。')
  }
  const cached = cache.getMember(session, id)
  const nickname = name || cached?.card || (cached?.nickname !== id && cached?.nickname)
  const mapped = await encodeStringId(id, ctx, session)
  return h.text(`名字：${displayName(nickname || '')}\n用户 ID：${id}\nOneBot 映射用户号：${mapped}`)
}
