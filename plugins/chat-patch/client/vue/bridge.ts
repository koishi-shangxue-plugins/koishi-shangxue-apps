import { send } from '@koishijs/client'
import type { ContactCacheItem, SatoriGatewayPayload } from '../../src/types'

declare module '@koishijs/client' {
  interface Events {
    'chat-patch/event'(payload: SatoriGatewayPayload): void
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isContact(value: unknown): value is ContactCacheItem {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return false
  return ['avatar', 'channelId', 'guildId'].every(key => value[key] === undefined || typeof value[key] === 'string')
}

// 桥接方法与服务端注册项一一对应，避免动态拼接事件名丢失参数类型。
export function requestConsole(method: string, params: Record<string, unknown>) {
  if (method === 'bootstrap') return send('chat-patch/bootstrap')
  if (method === 'config') return send('chat-patch/config')
  const { platform, selfId, channelId, limit, type, contacts, append } = params
  if (typeof platform !== 'string' || typeof selfId !== 'string') throw new Error('缺少机器人信息')
  if (method === 'history' && typeof channelId === 'string') {
    return send('chat-patch/history', {
      platform, selfId, channelId,
      limit: typeof limit === 'number' ? limit : undefined,
    })
  }
  if (method === 'contact-cache' && typeof type === 'string') {
    if (contacts !== undefined && (!Array.isArray(contacts) || !contacts.every(isContact))) {
      throw new Error('联系人数据格式错误')
    }
    return send('chat-patch/contact-cache', {
      platform, selfId, type, append: append === true,
      contacts: Array.isArray(contacts) ? contacts : undefined,
    })
  }
  throw new Error('无效的聊天室请求')
}
