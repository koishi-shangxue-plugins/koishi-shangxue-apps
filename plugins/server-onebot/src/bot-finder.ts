import type { Bot, Context } from 'koishi'

export interface BotScope {
  platform: string
  selfId: string
}

export function sameBot(a: Partial<BotScope>, b: BotScope) {
  return a.platform === b.platform && a.selfId === b.selfId
}

export function requireBot(ctx: Context, scope: BotScope): Bot {
  const bot = ctx.bots.find(candidate => sameBot(candidate, scope))
  if (!bot) throw new Error('The mapped adapter account is unavailable')
  return bot
}

// Read old installations without writing routing information into Koishi's bindings.
declare module 'koishi' {
  interface Tables {
    channelprivate: {
      id: number
      userId: string
      channelId: string
      botSelfId: string
      platform: string
      createdAt: Date
      updatedAt: Date
    }
    bindingchannel: {
      id: number
      channelId: string
      aid: number
      createdAt: Date
      updatedAt: Date
    }
  }
  interface Binding {
    botselfid?: string
  }
}

export function registerLegacyTables(ctx: Context) {
  ctx.model.extend('binding', { botselfid: 'string' })
  ctx.model.extend('channelprivate', {
    id: 'unsigned', userId: 'string', channelId: 'string', botSelfId: 'string',
    platform: 'string', createdAt: 'timestamp', updatedAt: 'timestamp',
  }, { primary: 'id', autoInc: true, unique: [['userId', 'channelId']] })
  ctx.model.extend('bindingchannel', {
    id: 'unsigned', channelId: 'string', aid: 'unsigned', createdAt: 'timestamp', updatedAt: 'timestamp',
  }, { primary: 'id', autoInc: true, unique: [['channelId'], ['aid']] })
}

function unique<T>(rows: T[]): T {
  if (rows.length !== 1) throw new Error('Unknown or ambiguous legacy OneBot ID')
  return rows[0]
}

export async function legacyTarget(ctx: Context, kind: 'user' | 'channel', aid: number) {
  const db = ctx.database
  if (kind === 'user') {
    const binding = unique(await db.get('binding', { aid }))
    const chats = await db.get('channelprivate', { platform: binding.platform, userId: binding.pid })
    const chat = chats.length ? unique(chats) : undefined
    const selfId = chat?.botSelfId || binding.botselfid
    const bot = unique(ctx.bots.filter(b => b.platform === binding.platform && (!selfId || b.selfId === selfId)))
    return {
      platform: bot.platform, selfId: bot.selfId, rawId: binding.pid,
      channelId: chat?.channelId || '', guildId: '',
    }
  }

  const { channelId } = unique(await db.get('bindingchannel', { aid }))
  const channels = await db.get('channel', { guildId: channelId })
  const exact = await db.get('channel', { id: channelId })
  const matches = [...channels, ...exact.filter(c => c.guildId !== channelId)]
  const channel = unique(matches)
  const bot = unique(ctx.bots.filter(b =>
    b.platform === channel.platform && (!channel.assignee || b.selfId === channel.assignee)
  ))
  return {
    platform: bot.platform, selfId: bot.selfId, rawId: channel.id,
    channelId: channel.id, guildId: channel.guildId || channelId,
  }
}
