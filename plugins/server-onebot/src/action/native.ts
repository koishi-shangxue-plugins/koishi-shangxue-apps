import type { Bot } from 'koishi'

// 仅声明桥接用到的 OneBot 扩展，不对其他平台假定同名方法可用。
interface NativeApi {
  canSendImage(): Promise<boolean>
  canSendRecord(): Promise<boolean>
  getForwardMsg(id: string): Promise<unknown>
  _request(action: 'get_forward_msg', params: { id: string, message_id: string }): Promise<unknown>
  markMsgAsRead(id: string): Promise<void>
  sendLike(user: string, times: number): Promise<void>
  deleteFriend(user: string): Promise<void>
  setGroupWholeBan(group: string, enable: boolean): Promise<void>
  setGroupAdmin(group: string, user: string, enable: boolean): Promise<void>
  setGroupCard(group: string, user: string, card: string): Promise<void>
  setGroupSpecialTitle(group: string, user: string, title: string, duration: number): Promise<void>
}

const nativeActions: Record<string, keyof NativeApi> = {
  mark_msg_as_read: 'markMsgAsRead',
  send_like: 'sendLike',
  delete_friend: 'deleteFriend',
  set_group_whole_ban: 'setGroupWholeBan',
  set_group_admin: 'setGroupAdmin',
  set_group_card: 'setGroupCard',
  set_group_special_title: 'setGroupSpecialTitle',
}

export function supportsAction(bots: Bot[], action: string) {
  const method = nativeActions[action]
  return !method || bots.some(bot => typeof nativeApi(bot)[method] === 'function')
}

export function nativeApi(bot: Bot): Partial<NativeApi> {
  if (bot.platform !== 'onebot') return {}
  return (bot as Bot & { internal?: Partial<NativeApi> }).internal ?? {}
}

export function requireNative<K extends keyof NativeApi>(bot: Bot, method: K): NativeApi[K] {
  const api = nativeApi(bot)
  if (typeof api[method] !== 'function') throw new Error('Adapter does not support ' + method)
  return api[method].bind(api)
}
