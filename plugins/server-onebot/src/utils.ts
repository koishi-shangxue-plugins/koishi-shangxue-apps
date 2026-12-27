import type { Context, h } from 'koishi'
import type { CQCode, OneBotMessage } from './types'
import { normalizeSelfId, Route } from './overflow/ids'
import { oneBotMessageToElements as convert } from './overflow/messages'
import { defaultPassiveReplyCache } from './overflow/passive-reply-cache'
import { sendToRoute } from './overflow/send'

export { encodeStringId, encodeChannelId, decodeStringId, decodeChannelId } from './overflow/ids'
export { elementsToOneBotMessage, sessionToOneBotEvent, parseCQCode } from './overflow/messages'

export function oneBotMessageToElements(message: string | OneBotMessage[], ctx: Context) {
  return convert(message, ctx, { autoEscape: true })
}

export function storeRecentSession(session: any) {
  defaultPassiveReplyCache.record(session)
}

export function getRecentSessions() {
  return defaultPassiveReplyCache.getRecentSessions()
}

export function sendWithSession(
  ctx: Context, channelId: string, userId: string | null, elements: h[],
  isDirect = false, selfId?: string, platform?: string,
) {
  const bots = ctx.bots.filter(bot => (!selfId || bot.selfId === selfId) && (!platform || bot.platform === platform))
  if (bots.length !== 1) throw new Error('A unique adapter account is required')
  const route: Route = {
    platform: bots[0].platform, selfId: bots[0].selfId, userId, isDirect,
    channelId: isDirect ? '' : channelId,
  }
  return sendToRoute(ctx, route, elements)
}

export function generateId(): string {
  return Math.random().toString(36).substring(2) + Date.now().toString(36)
}

export function createHeartbeatEvent(selfId: string, platform: string, interval: number, online = false): any {
  return {
    post_type: 'meta_event',
    meta_event_type: 'heartbeat',
    time: Math.floor(Date.now() / 1000),
    self_id: normalizeSelfId(selfId),
    status: {
      app_initialized: true,
      app_enabled: true,
      app_good: online,
      online,
      good: online,
    },
    interval,
  }
}

export function createLifecycleEvent(selfId: string, platform: string, subType: 'enable' | 'disable' | 'connect'): any {
  return {
    post_type: 'meta_event',
    meta_event_type: 'lifecycle',
    sub_type: subType,
    time: Math.floor(Date.now() / 1000),
    self_id: normalizeSelfId(selfId),
  }
}

export function cqCodeToOneBotMessage(cqCodes: CQCode[]): OneBotMessage[] {
  return cqCodes.map(cq => ({
    type: cq.type,
    data: cq.data
  }))
}
