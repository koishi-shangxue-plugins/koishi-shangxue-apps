import { ActionHandler, ClientState, OneBotHandlerConfig, VersionInfo, StatusInfo } from '../../types'
import { nativeApi } from '../native'
import { loggerError } from '../../index'
import { Context, Universal } from 'koishi'

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { conversationKey, resolveIdentity } from '../../overflow/ids'
import { defaultMessageIdMapper } from '../../overflow/message-id-mapper'
import { defaultEntityCache, defaultPassiveReplyCache } from '../../overflow/passive-reply-cache'
import { sessionToOneBotEvent } from '../../overflow/messages'

export function createSystemHandlers(ctx: Context, config?: OneBotHandlerConfig): Record<string, ActionHandler> {
  const cache = config?.passiveReplyCache ?? defaultPassiveReplyCache

  async function capability(method: 'canSendImage' | 'canSendRecord') {
    for (const bot of ctx.bots) {
      if (bot.status !== Universal.Status.ONLINE) continue
      const api = nativeApi(bot)
      if (!api[method]) continue
      try {
        if (await api[method]() === true) return { yes: true }
      } catch (error) {
        loggerError('OneBot capability query failed', error)
      }
    }
    return { yes: false }
  }

  async function history(kind: 'channel' | 'user', id: number | string) {
    const target = await resolveIdentity(ctx, kind, id)
    const key = conversationKey({ ...target, userId: target.rawId, isDirect: kind === 'user' })
    const messages = []
    for (const entry of cache.getRecentSessions()) {
      if (conversationKey(entry) !== key) continue
      const event = entry.event ?? await sessionToOneBotEvent(entry.session, ctx, config?.selfId, config)
      if (!event) continue
      if (kind === 'channel' && config?.groupname) {
        messages.push({ ...event, group_name: config.groupname })
      } else {
        messages.push(event)
      }
    }
    return { messages: messages.sort((a, b) => b.time - a.time) }
  }

  let packageInfo: { name?: string; version?: string } = {}
  try {
    const packagePath = ['..', '../../..', '../../../../..']
      .map(path => resolve(__dirname, path, 'package.json'))
      .find(path => existsSync(path))
    const packageContent = readFileSync(packagePath, 'utf-8')
    packageInfo = JSON.parse(packageContent)
  } catch (error) {
    loggerError('Failed to read package.json:', error)
  }

  return {

    get_version_info: async (params: {}, clientState: ClientState) => {
      return {
        app_name: config?.appName || packageInfo.name?.replace('koishi-plugin-', '') || 'server-onebot',
        app_version: packageInfo.version || '1.0.0',
        protocol_version: 'v11',
        runtime_version: process.version,
        runtime_os: process.platform,
      } as VersionInfo
    },


    get_status: async (params: {}, clientState: ClientState) => {
      const online = ctx.bots.some(bot => bot.status === Universal.Status.ONLINE)
      return {
        online, good: online,
        stat: {
          packet_received: 0,
          packet_sent: 0,
          packet_lost: 0,
          message_received: 0,
          message_sent: 0,
          disconnect_times: 0,
          lost_times: 0,
        }
      } as StatusInfo
    },


    clean_cache: async () => {
      cache.clear()
      const entities = config?.entityCache ?? defaultEntityCache
      const messages = config?.messageIdMapper ?? defaultMessageIdMapper
      entities.clear()
      messages.clear()
      return {}
    },
    can_send_image: () => capability('canSendImage'),
    can_send_record: () => capability('canSendRecord'),

    get_word_slices: async ({ content }) => ({
      slices: content.split(/\s+/).filter(Boolean),
    }),

    get_group_msg_history: params => history('channel', params.group_id),
    get_friend_msg_history: params => history('user', params.user_id),
  }
}
