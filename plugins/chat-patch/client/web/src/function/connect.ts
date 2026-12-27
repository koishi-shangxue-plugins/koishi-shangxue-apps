import { dispatch, msgPreprocess } from './msg';
import { botKey, connectBackend, getActiveBot, request, setActiveBot, type SatoriEvent } from './satori';
import { mapAction, satoriEventToOneBot, satoriResponseToOneBot } from './satori-model';
import { useAuthStore } from '../state/auth';
import { useChatStore } from '../state/chat';
import { useContactStore } from '../state/contact';
import { useSettingsStore } from '../state/settings';
import { getMsgRawTxt, hasAtMe, updateBaseOnMsgList } from './utils/msgUtil';
import { getSessionDedupKey, normalizeSessionId, setSessionContact, upsertSessionContact } from './utils/sessionUtil';
import { buildQqGroupAvatar } from './utils/avatarUtil';
import type { ConnectionHistoryItem } from './elements/system';
import type { UserFriendElem, UserGroupElem } from './elements/information';
import { CLIENT_MESSAGE_CACHE_LIMIT, encodeKeyPart, isGroupMessage, identityDebug, identityInfoCache, identityCacheKey, pendingBotEvents, botEventKey, isActiveBot, isCurrentBotEvent, writeHistory, login, setJsonMap, hasUsableAvatar, normalizeGroupId, getString, isPlainSuccessText, getObject } from './connection-state'
import { resolveGroupIdentity, fetchUserIdentity } from './identity'
import { getPrivateSendUserId, sendPrivateSatoriMessage } from './chat-history'
import { loadContactType, loadContactsFromCache } from './contacts'

export { getCachedUserAvatar, login, appendAccessToken, decodeStoredToken } from './connection-state'
export { requestUserAvatar } from './identity'
export { fetchForwardMessage, type SendForwardResult, sendForwardMessage, type SaveSelfMessagePayload, saveSentSelfMessage, clearAllCache, loadChatHistoryFromCache } from './chat-history'
export { refreshAllBots, loadGroupMembersFromCache, loadContactsFromCache } from './contacts'

export let websocket: WebSocket | undefined = undefined
let disposeConnection: (() => void) | null = null

function recordBotMessage(platform: string, selfId: string, msg: Record<string, unknown>) {
  if (!msg.local_time) msg.local_time = Date.now()
  if (!msg.timestamp_ms) msg.timestamp_ms = Number(msg.time) * 1000 || Date.now()
  identityDebug('recordBotMessage: enter', {
    platform,
    selfId,
    post_type: msg.post_type,
    message_type: msg.message_type,
    group_id: msg.group_id,
    user_id: msg.user_id,
    channel_id: msg.channel_id,
    sender: msg.sender,
  })
  const isGroup = isGroupMessage(msg)
  const channelId = typeof msg.channel_id === 'string' ? msg.channel_id : ''
  const guildId = typeof msg.guild_id === 'string' ? msg.guild_id : ''
  const sessionId = String(
    isGroup
      ? (msg.group_id || channelId || guildId || '')
      : (msg.user_id || channelId || ''),
  )
  if (!sessionId || sessionId === '0') {
    identityDebug('recordBotMessage: skipped invalid session', { sessionId, msg })
    return
  }
  const sessionKey = String(channelId || sessionId)
  identityDebug('recordBotMessage: session', { sessionId })
  const sender = getObject(msg.sender)
  const hasSenderAvatar = hasUsableAvatar(sender.avatar)
  const senderId = String(
    sender.user_id
      || msg.user_id
      || channelId
      || '',
  )
  const raw = getMsgRawTxt(msg) || (typeof msg.raw_message === 'string' ? msg.raw_message : '')
  const senderName = String(sender.card || sender.nickname || (isGroup ? senderId : ''))
  const rawPreview = isGroup && senderName ? `${senderName}: ${raw}` : raw
  const cachedGroupInfo = isGroup
    ? identityInfoCache.get(identityCacheKey('group', platform, selfId, sessionId))
    : undefined
  const eventGroupName = typeof msg.group_name === 'string' ? msg.group_name : ''
  const eventGroupAvatar = hasUsableAvatar(msg.group_avatar) ? getString(msg.group_avatar) : ''
  const groupName = isGroup
    ? (eventGroupName || cachedGroupInfo?.name || sessionId)
    : undefined
  const groupAvatar = isGroup
    ? (eventGroupAvatar || cachedGroupInfo?.avatar || buildQqGroupAvatar(platform, sessionId) || undefined)
    : undefined
  const contactStore = useContactStore()
  const state = contactStore.botStates.get(botKey(platform, selfId)) ?? {
    userList: [],
    baseList: [],
    onMsgList: [],
  }
  const rawTime = Number(msg.time)
  const sessionTime = Number.isFinite(rawTime) && rawTime > 0 ? rawTime : Date.now() / 1000
  let session: Record<string, unknown> = {
    user_id: isGroup ? undefined : sessionId,
    group_id: isGroup ? sessionId : undefined,
    group_name: groupName,
    nickname: isGroup ? '' : String(sender.nickname ?? senderId ?? sessionId),
    remark: '',
    avatar: isGroup ? groupAvatar : (hasUsableAvatar(sender.avatar) ? getString(sender.avatar) : undefined),
    raw_msg: rawPreview,
    raw_msg_base: raw,
    highlight: hasAtMe(msg) ? '[有人@你]' : undefined,
    time: sessionTime,
    message_id: String(msg.message_id ?? ''),
    new_msg: true,
    channel_id: typeof msg.channel_id === 'string' ? msg.channel_id : undefined,
    guild_id: typeof msg.guild_id === 'string' ? msg.guild_id : undefined,
  }
  const typedSession = session as unknown as UserFriendElem & UserGroupElem
  const memberContact = isGroup && senderId && senderId !== '0'
    ? {
        user_id: senderId,
        nickname: String(sender.nickname || sender.card || senderName || senderId),
        remark: String(sender.nickname || sender.card || senderName || senderId),
        avatar: hasUsableAvatar(sender.avatar) ? getString(sender.avatar) : undefined,
        class_id: 0,
        class_name: '我的好友',
        _groupMember: true,
        raw_msg: senderName ? `${senderName}: ${raw}` : raw,
        raw_msg_base: raw,
        time: sessionTime,
        message_id: String(msg.message_id ?? ''),
        guild_id: typeof msg.guild_id === 'string' ? msg.guild_id : undefined,
      } as UserFriendElem & UserGroupElem
    : undefined
  let baseList = [...state.baseList]
  if (isGroup) {
    // 群消息进入群会话列表，群成员只进联系人列表
    state.userList = upsertSessionContact(state.userList, typedSession)
    if (memberContact) {
      state.userList = upsertSessionContact(state.userList, memberContact)
    }
    const existing = state.onMsgList.find((item) => {
      const itemChannelId = String(item.channel_id || item.channelId || '')
      if (itemChannelId) {
        return normalizeGroupId(itemChannelId) === normalizeGroupId(channelId || sessionId)
      }
      return String(item.group_id) === sessionId
    })
    if (existing) {
      const previousAvatar = existing.avatar
      const previousGroupName = existing.group_name
      Object.assign(existing, session)
      if (!hasUsableAvatar(session.avatar) && hasUsableAvatar(previousAvatar)) {
        existing.avatar = previousAvatar
      }
      if (
        !msg.group_name &&
        previousGroupName &&
        String(previousGroupName) !== String(sessionId)
      ) {
        existing.group_name = previousGroupName
      }
      session = existing
    } else {
      state.onMsgList.unshift(session)
    }
    const baseKey = normalizeSessionId(sessionKey)
    const baseIndex = baseList.findIndex(([, value]) => value === session)
    if (baseIndex >= 0) {
      baseList[baseIndex] = [baseKey, typedSession]
    } else {
      baseList.push([baseKey, typedSession])
    }
  } else {
    const existing = state.onMsgList.find((item) => {
      const itemChannelId = String(item.channel_id || item.channelId || '')
      if (itemChannelId) {
        return itemChannelId === String(sessionId)
      }
      return String(item.user_id) === sessionId
    })
    if (existing) {
      const previousAvatar = existing.avatar
      const previousNickname = existing.nickname
      const previousRemark = existing.remark
      Object.assign(existing, session)
      if (existing._groupMember) existing._groupMember = false
      if (!hasUsableAvatar(session.avatar) && hasUsableAvatar(previousAvatar)) {
        existing.avatar = previousAvatar
      }
      if (!isGroup && !sender.nickname && previousNickname) {
        existing.nickname = previousNickname
      }
      if (!isGroup && !existing.remark && previousRemark) {
        existing.remark = previousRemark
      }
      session = existing
    } else {
      state.onMsgList.unshift(session)
    }
    const baseKey = normalizeSessionId(sessionKey)
    const baseIndex = baseList.findIndex(([, value]) => value === session)
    if (baseIndex >= 0) {
      baseList[baseIndex] = [baseKey, typedSession]
    } else {
      baseList.push([baseKey, typedSession])
    }
  }
  contactStore.botStates.set(botKey(platform, selfId), {
    userList: [...state.userList],
    baseList,
    onMsgList: [...state.onMsgList],
  })
  if (isGroup && isActiveBot({ platform, selfId })) {
    contactStore.userList = upsertSessionContact(contactStore.userList, typedSession)
    if (memberContact) {
      contactStore.userList = upsertSessionContact(contactStore.userList, memberContact)
    }
  }
  if (
    isActiveBot({ platform, selfId }) &&
    !contactStore.baseOnMsgList.has(normalizeSessionId(sessionKey))
  ) {
    setSessionContact(contactStore.baseOnMsgList, session as unknown as UserFriendElem & UserGroupElem)
    updateBaseOnMsgList()
  }

  const chatStore = useChatStore()
  const cacheKey = [platform, selfId, sessionKey].map(encodeKeyPart).join(':')
  const messages = chatStore.sessionMessageCache.get(cacheKey) ?? []
  const messageId = String(msg.message_id ?? '')
  if (messageId && !messages.some((item) => String(item.message_id) === messageId)) {
    messages.push(msg)
    if (messages.length > CLIENT_MESSAGE_CACHE_LIMIT) {
      messages.splice(0, messages.length - CLIENT_MESSAGE_CACHE_LIMIT)
    }
    chatStore.sessionMessageCache.set(cacheKey, messages)
  }
  const currentShowId = String(chatStore.chatInfo.show.id ?? '')
  const currentShowType = String(chatStore.chatInfo.show.type ?? '')
  const msgChannelId = String(msg.channel_id ?? '')
  const showChannelId = String(chatStore.chatInfo.show.channel_id ?? '')
  const isCurrentChat = isActiveBot({ platform, selfId }) && (
    (isGroup && currentShowType === 'group' && String(sessionId) === currentShowId) ||
    (!isGroup && currentShowType === 'user' && String(sessionId) === currentShowId) ||
    (msgChannelId && showChannelId && msgChannelId === showChannelId)
  )
  if (
    isCurrentChat &&
    messageId &&
    !chatStore.messageList.some((item) => String(item.message_id) === messageId)
  ) {
    // 实时消息直接写入当前聊天窗口，避免依赖旧的消息解析链路
    chatStore.messageList.push(msg)
  }
  const knownSessionAvatar = contactStore.baseOnMsgList.get(normalizeSessionId(sessionKey))
    ?? contactStore.baseOnMsgList.get(normalizeSessionId(sessionId))
  const knownWithAvatar = hasUsableAvatar(session.avatar)
    || Boolean(
      knownSessionAvatar &&
      hasUsableAvatar(knownSessionAvatar.avatar) &&
      (isGroup
        ? knownSessionAvatar.group_id !== undefined
        : knownSessionAvatar.user_id !== undefined),
    )
  identityDebug('recordBotMessage', {
    platform,
    selfId,
    isGroup,
    sessionId,
    senderId,
    knownWithAvatar,
    sessionAvatar: session.avatar,
    baseAvatar: knownSessionAvatar?.avatar,
  })
  if (isGroup) {
    identityDebug('recordBotMessage: group identity branch', {
      sessionId,
      senderId,
      knownWithAvatar,
      hasSenderAvatar,
    })
    void resolveGroupIdentity(
      platform,
      selfId,
      sessionId,
      typeof msg.guild_id === 'string' ? msg.guild_id : '',
      channelId,
      session,
      msg,
    )
    if (senderId && senderId !== '0') {
      void fetchUserIdentity(platform, selfId, senderId, null, msg)
      if (isCurrentChat) {
        const members = chatStore.chatInfo.info.group_members
        const member = {
          user_id: senderId,
          nickname: String(sender.nickname || sender.card || senderName || senderId),
          card: String(sender.card || ''),
          role: String(sender.role || ''),
          avatar: hasUsableAvatar(sender.avatar) ? getString(sender.avatar) : undefined,
          title: '',
          join_time: 0,
          last_sent_time: Math.floor(sessionTime),
          level: 0,
          rank: '',
          sex: '',
          shutup_time: 0,
        }
        const index = members.findIndex((item) => String(item.user_id) === senderId)
        if (index >= 0) Object.assign(members[index], member)
        else members.push(member)
      }
    }
  } else if (senderId && senderId !== '0') {
    identityDebug('recordBotMessage: private identity branch', {
      sessionId,
      senderId,
      knownWithAvatar,
      hasSenderAvatar,
    })
    void fetchUserIdentity(platform, selfId, senderId, session, msg)
  }
}

export function restoreBotStateFromMessageCache(platform: string, selfId: string) {
  const chatStore = useChatStore()
  const contactStore = useContactStore()
  const prefix = `${encodeKeyPart(platform)}:${encodeKeyPart(selfId)}:`
  const sessions: Array<UserFriendElem & UserGroupElem> = []
  for (const [key, messages] of chatStore.sessionMessageCache) {
    if (!key.startsWith(prefix)) continue
    const msg = messages[messages.length - 1]
    if (!msg) continue
    const isGroup = isGroupMessage(msg)
    const id = String(isGroup
      ? (msg.group_id || msg.channel_id || msg.guild_id)
      : (msg.user_id || msg.channel_id))
    if (!id || id === '0') continue
    const sender = getObject(msg.sender)
    const senderId = getString(sender.user_id) || getString(msg.user_id) || ''
    const senderName = getString(sender.card) || getString(sender.nickname) || (isGroup ? senderId : '')
    const raw = getMsgRawTxt(msg) || (typeof msg.raw_message === 'string' ? msg.raw_message : '')
    const cachedGroupInfo = isGroup
      ? identityInfoCache.get(identityCacheKey('group', platform, selfId, id))
      : undefined
    const eventGroupAvatar = hasUsableAvatar(msg.group_avatar) ? getString(msg.group_avatar) : ''
    sessions.push({
      user_id: isGroup ? undefined : id,
      group_id: isGroup ? id : undefined,
      group_name: isGroup
        ? (getString(msg.group_name) || cachedGroupInfo?.name || id)
        : '',
      nickname: isGroup ? '' : getString(sender.nickname) || getString(sender.card) || id,
      remark: isGroup ? '' : getString(sender.nickname) || '',
      avatar: isGroup
        ? (eventGroupAvatar || cachedGroupInfo?.avatar || buildQqGroupAvatar(platform, id) || '')
        : hasUsableAvatar(sender.avatar) ? getString(sender.avatar) : '',
      raw_msg: isGroup && senderName ? `${senderName}: ${raw}` : raw,
      raw_msg_base: raw,
      highlight: hasAtMe(msg) ? '[有人@你]' : undefined,
      time: Number(msg.local_time ?? msg.timestamp_ms ?? (Number(msg.time) ? Number(msg.time) * 1000 : 0)),
      message_id: getString(msg.message_id),
      channel_id: getString(msg.channel_id),
      guild_id: getString(msg.guild_id),
    } as UserFriendElem & UserGroupElem)
  }
  if (!sessions.length) return

  const state = contactStore.botStates.get(botKey(platform, selfId)) ?? {
    userList: [],
    baseList: [],
    onMsgList: [],
  }
  const baseMap = new Map<string, UserFriendElem & UserGroupElem>()
  for (const [, value] of state.baseList) {
    const id = getSessionDedupKey(value)
    if (id !== '0' && id !== '') baseMap.set(id, value)
  }
  const baseList = [...baseMap.entries()]
  const baseKeys = new Set(baseList.map(([key]) => key))
  const existing = new Set(
    state.onMsgList.map((item) => {
      const id = getSessionDedupKey(item)
      return id !== '0' && id !== '' ? id : ''
    }).filter(Boolean),
  )
  for (const session of sessions) {
    const id = getSessionDedupKey(session)
    if (id !== '0' && id !== '' && !existing.has(id)) {
      state.onMsgList.unshift(session)
      existing.add(id)
    }
    if (id !== '0' && id !== '' && !baseKeys.has(id)) {
      baseList.push([normalizeSessionId(String(session.channel_id || session.channelId || session.user_id || session.group_id || '')), session])
      baseKeys.add(id)
    }
  }
  contactStore.botStates.set(botKey(platform, selfId), {
    userList: [...state.userList],
    baseList,
    onMsgList: [...state.onMsgList],
  })
}

function onSatoriEvent(event: SatoriEvent) {
  const oneBot = satoriEventToOneBot(event.body, String(event.platform || ''))
  if (oneBot) {
    oneBot._rawSatori = {
      type: event.type,
      platform: event.platform,
      selfId: event.selfId,
      timestamp: event.timestamp,
      sn: event.sn,
      body: event.body,
    }
  }
  identityDebug('satori event', { event, oneBot })
  if (!oneBot) return
  if (!isCurrentBotEvent(event)) {
    const key = botEventKey(event.platform, event.selfId)
    const events = pendingBotEvents.get(key) ?? []
    events.push(event)
    if (events.length > 500) events.splice(0, events.length - 500)
    pendingBotEvents.set(key, events)
  }
  if (oneBot.post_type === 'message' || oneBot.post_type === 'message_sent') {
    void msgPreprocess(oneBot, {
      platform: String(event.platform || oneBot.platform || ''),
      selfId: String(event.selfId || oneBot.self_id || ''),
    }).then((processed) => {
      if (!processed) return
      recordBotMessage(event.platform, event.selfId, processed)
      // 只有当前机器人写入全局 UI；其他机器人仍在上方实时记录。
      if (isCurrentBotEvent(event)) {
        dispatch(processed)
      }
    }).catch(() => {
      recordBotMessage(event.platform, event.selfId, oneBot)
      if (isCurrentBotEvent(event)) {
        dispatch(oneBot)
      }
    })
  } else if (isCurrentBotEvent(event)) {
    dispatch(oneBot)
  }
}

export function flushPendingBotEvents(platform: string, selfId: string) {
  const key = botEventKey(platform, selfId)
  const events = pendingBotEvents.get(key)
  if (!events?.length) return
  pendingBotEvents.delete(key)
  for (const event of events) {
    const oneBot = satoriEventToOneBot(event.body, String(event.platform || ''))
    if (oneBot) {
      oneBot._rawSatori = {
        type: event.type,
        platform: event.platform,
        selfId: event.selfId,
        timestamp: event.timestamp,
        sn: event.sn,
        body: event.body,
      }
    }
    if (oneBot) {
      void msgPreprocess(oneBot, {
        platform: String(event.platform || oneBot.platform || ''),
        selfId: String(event.selfId || oneBot.self_id || ''),
      }).then((processed) => {
        if (processed) dispatch(processed)
      }).catch(() => {
        dispatch(oneBot)
      })
    }
  }
}

function onSatoriReady(logins: Array<{ platform: string; selfId: string; name: string; avatar?: string; features?: string[] }>) {
  login.creating = false
  login.status = true
  const authStore = useAuthStore()
  const visibleLogins = logins
  for (const item of visibleLogins) {
    if (!item.platform || !item.selfId) continue
    identityInfoCache.set(identityCacheKey('user', item.platform, item.selfId, item.selfId), {
      name: item.name || item.selfId,
      avatar: item.avatar || '',
      raw: {
        id: item.selfId,
        user_id: item.selfId,
        nickname: item.name || item.selfId,
        name: item.name || item.selfId,
        avatar: item.avatar || '',
      },
    })
  }
  const first = visibleLogins[0]
  if (!first) return
  const current = getActiveBot()
  const selected = (current && visibleLogins.find((item) => {
    return item.platform === current.platform && item.selfId === current.selfId
  })) ?? first

  setActiveBot(selected.platform, selected.selfId)
  setJsonMap()
  login.uin = selected.selfId
  login.nickname = selected.name
  login.platform = selected.platform
  login.satoriLogins = visibleLogins
  login.selectedSatoriBot = botKey(selected.platform, selected.selfId)
  authStore.loginInfo = {
    uin: selected.selfId,
    user_id: selected.selfId,
    nickname: selected.name,
    platform: selected.platform,
    avatar: selected.avatar,
    satoriLogins: visibleLogins,
    selectedSatoriBot: botKey(selected.platform, selected.selfId),
  }
  authStore.botInfo = {
    app_name: 'Satori',
    app_version: '1.0',
    platform: selected.platform,
  }
  saveConnectionToHistory(login.address, login.token, selected.selfId, selected.name)
  flushPendingBotEvents(selected.platform, selected.selfId)
  void loadContactsFromCache()
}

function startSatori() {
  disposeConnection?.()
  login.creating = true
  disposeConnection = connectBackend(onSatoriEvent, onSatoriReady, (online) => {
    login.status = online
    login.creating = !online
  })
}

export class Connector {
  static create(address: string, token: string, _wss?: boolean) {
    login.address = address || 'Satori'
    login.token = token || ''
    startSatori()
  }

  static onopen(_address: string, _token?: string) {
    login.creating = false
    login.status = true
  }

  static onmessage(message: string) {
    try {
      dispatch(JSON.parse(message) as Record<string, unknown>)
    } catch {
      // 忽略无效消息
    }
  }

  static onclose(_code: number, _message?: string, _address?: string, _token?: string) {
    login.status = false
  }

  static close() {
    disposeConnection?.()
    disposeConnection = null
    login.status = false
  }

  static forceDisconnect(_reason?: string) {
    Connector.close()
    setTimeout(() => {
      if (!login.creating) startSatori()
    }, 1000)
  }

  static async callApi(api: string, args: Record<string, unknown>): Promise<unknown | undefined> {
    const mapped = mapAction(api, args)
    if (!mapped) return undefined
    const active = getActiveBot()
    const privateUserId = getPrivateSendUserId(api, args)
    if (privateUserId) {
      const result = await sendPrivateSatoriMessage(
        privateUserId,
        getString(mapped.params.content),
        getString(args.group_id) || getString(args.guild_id) || undefined,
        active,
        getString(mapped.params.channel_id) || getString(args.channel_id),
      )
      const response = satoriResponseToOneBot(api, result.data, active.platform)
      response.channel_id = result.channelId
      response.channelId = result.channelId
      return response.data
    }
    const data = await request(mapped.method, mapped.params, active)
    return satoriResponseToOneBot(api, data, active.platform).data
  }

  static send(action: string, value: Record<string, unknown> = {}, echo?: string) {
    const mapped = mapAction(action, value)
    if (!mapped) {
      dispatch({ retcode: 404, data: null }, echo)
      return
    }
    const active = getActiveBot()
    const privateUserId = getPrivateSendUserId(action, value)
    if (privateUserId) {
      void sendPrivateSatoriMessage(
        privateUserId,
        getString(mapped.params.content),
        getString(value.group_id) || getString(value.guild_id) || undefined,
        active,
        getString(mapped.params.channel_id) || getString(value.channel_id),
      )
        .then((result) => {
          if (isPlainSuccessText(result.data)) return
          const response = satoriResponseToOneBot(action, result.data, active.platform)
          response.channel_id = result.channelId
          response.channelId = result.channelId
          dispatch(response, echo)
        })
        .catch((error: unknown) => {
          dispatch({ retcode: -1, data: null, error: String(error) }, echo)
        })
      return
    }
    if (active && (action === 'get_friend_list' || action === 'get_group_list')) {
      const type = action === 'get_friend_list' ? 'friend' : 'group'
      void loadContactType(active, { type, action, echo })
      return
    }
    void request(mapped.method, mapped.params, active)
      .then((data) => {
        if (isPlainSuccessText(data)) return
        const response = satoriResponseToOneBot(action, data, active.platform)
        dispatch(response, echo)
      })
      .catch((error: unknown) => {
        dispatch({ retcode: -1, data: null, error: String(error) }, echo)
      })
  }

  static sendSeeMod(_name: string, _value: Record<string, unknown>, echo?: string) {
    dispatch({ retcode: 404, data: null }, echo)
  }

  static sendRaw(_name: string, _value: Record<string, unknown>, echo?: string) {
    dispatch({ retcode: 404, data: null }, echo)
  }

  static sendRawJson(str: string) {
    try {
      const parsed = JSON.parse(str) as Record<string, unknown>
      Connector.send(String(parsed.action ?? ''), getObject(parsed.params))
    } catch {
      // 忽略无效的原始消息
    }
  }
}

export function loadConnectionHistory(): ConnectionHistoryItem[] {
  return login.connectionHistory
}

export function saveConnectionToHistory(address: string, token: string, uin?: string, nickname?: string) {
  const settingsStore = useSettingsStore()
  const history = login.connectionHistory
  const existing = history.findIndex((item) => item.address === address)
  const item: ConnectionHistoryItem = {
    address,
    token: settingsStore.sysConfig.save_password ? token : '',
    uin,
    nickname,
    lastConnected: Date.now(),
  }
  if (existing >= 0) {
    history[existing] = item
  } else {
    history.unshift(item)
    if (history.length > 10) history.pop()
  }
  writeHistory(history)
}

export function loadConnectionFromHistory(item: ConnectionHistoryItem) {
  login.address = item.address
  login.token = item.token
}

export function deleteConnectionHistory(index: number) {
  if (index >= 0 && index < login.connectionHistory.length) {
    login.connectionHistory.splice(index, 1)
    writeHistory(login.connectionHistory)
  }
}
