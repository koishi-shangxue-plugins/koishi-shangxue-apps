import { botKey, getLogins } from './satori';
import { useChatStore } from '../state/chat';
import { useContactStore } from '../state/contact';
import { updateBaseOnMsgList } from './utils/msgUtil';
import { normalizeSessionId } from './utils/sessionUtil';
import { buildQqGroupAvatar } from './utils/avatarUtil';
import type { UserFriendElem, UserGroupElem } from './elements/information';
import { isPrivateMessage, identityDebug, identityInfoCache, identityInflight, identityCacheKey, markIdentityLookup, hasIdentityData, login, hasUsableAvatar, requestIdentityCache, getString, getObject } from './connection-state'

export function requestUserAvatar(
  platform: string,
  selfId: string,
  userId: string,
  msg: Record<string, unknown>,
) {
  if (!userId || userId === '0') return
  void fetchUserIdentity(platform, selfId, userId, null, msg)
}

function applyUserIdentity(
  userId: string,
  session: Record<string, unknown> | null,
  msg: Record<string, unknown>,
  name: string,
  avatar: string,
  channelId = '',
) {
  if (name && session) {
    session.nickname = name
    session.remark = name
  }
  if (avatar && session) session.avatar = avatar
  if (channelId && session && !getString(session.channel_id)) {
    session.channel_id = channelId
  }
  if (msg.sender && typeof msg.sender === 'object') {
    const sender = getObject(msg.sender)
    if (avatar) sender.avatar = avatar
    if (name) sender.nickname = name
  }
  syncUserIdentity(userId, name, avatar, channelId)
  const chatStore = useChatStore()
  const applySenderAvatar = (item: Record<string, unknown>) => {
    const itemSender = getObject(item.sender)
    if (String(itemSender.user_id) !== userId) return
    if (avatar) itemSender.avatar = avatar
    if (name) itemSender.nickname = name
  }
  chatStore.messageList.forEach(applySenderAvatar)
  for (const messages of chatStore.sessionMessageCache.values()) {
    messages.forEach(applySenderAvatar)
  }
}

function syncUserIdentity(userId: string, name: string, avatar: string, channelId = '') {
  const contactStore = useContactStore()
  const applyUser = (target: Record<string, unknown>) => {
    if (name) {
      target.nickname = name
      target.remark = name
    }
    if (avatar) target.avatar = avatar
    else if (target.avatar && !hasUsableAvatar(target.avatar)) delete target.avatar
    if (channelId) {
      if (!getString(target.channel_id)) target.channel_id = channelId
      if (!getString(target.channelId)) target.channelId = channelId
    }
  }
  const globalSession = contactStore.baseOnMsgList.get(String(userId))
  if (globalSession) {
    applyUser(globalSession as unknown as Record<string, unknown>)
    contactStore.baseOnMsgList.set(String(userId), globalSession)
  }
  const globalItem = contactStore.onMsgList.find((item) => {
    return String(item.user_id) === userId
  })
  if (globalItem) {
    applyUser(globalItem as unknown as Record<string, unknown>)
    contactStore.onMsgList = [...contactStore.onMsgList]
  }
  const friendItem = contactStore.userList.find((item) => {
    return String(item.user_id) === userId
  })
  if (friendItem) {
    applyUser(friendItem as unknown as Record<string, unknown>)
    contactStore.userList = [...contactStore.userList]
  }
  updateBaseOnMsgList()
}

function syncGroupIdentity(
  sessionId: string,
  apply: (target: Record<string, unknown>) => void,
) {
  const contactStore = useContactStore()
  const globalSession = contactStore.baseOnMsgList.get(String(sessionId))
  if (globalSession) {
    apply(globalSession as unknown as Record<string, unknown>)
    contactStore.baseOnMsgList.set(String(sessionId), globalSession)
  }
  const globalItem = contactStore.onMsgList.find((item) => {
    return String(item.group_id) === sessionId
  })
  if (globalItem) {
    apply(globalItem as unknown as Record<string, unknown>)
    contactStore.onMsgList = [...contactStore.onMsgList]
  }
  const groupItem = contactStore.userList.find((item) => {
    return String(item.group_id) === sessionId
  })
  if (groupItem) {
    apply(groupItem as unknown as Record<string, unknown>)
    contactStore.userList = [...contactStore.userList]
  }
  updateBaseOnMsgList()
}

function updateBotStateGroup(
  platform: string,
  selfId: string,
  sessionId: string,
  apply: (target: Record<string, unknown>) => void,
) {
  const contactStore = useContactStore()
  const state = contactStore.botStates.get(botKey(platform, selfId))
  const session = state?.onMsgList.find((item) => String(item.group_id) === sessionId)
  if (!state || !session) return
  apply(session as unknown as Record<string, unknown>)
  const key = normalizeSessionId(String(session.channel_id || session.channelId || sessionId))
  const baseList = [...state.baseList]
  const baseIndex = baseList.findIndex(([, value]) => value === session)
  const typedSession = session as unknown as UserFriendElem & UserGroupElem
  if (baseIndex >= 0) {
    baseList[baseIndex] = [key, typedSession]
  } else {
    baseList.push([key, typedSession])
  }
  contactStore.botStates.set(botKey(platform, selfId), {
    userList: [...state.userList],
    baseList,
    onMsgList: [...state.onMsgList],
  })
}

export async function resolveGroupIdentity(
  platform: string,
  selfId: string,
  sessionId: string,
  guildId: string,
  channelId: string,
  session: Record<string, unknown>,
  msg: Record<string, unknown>,
) {
  if (!sessionId || sessionId === '0') return
  const key = identityCacheKey('group', platform, selfId, sessionId)
  const cachedInfo = identityInfoCache.get(key)
  if (!hasIdentityData(cachedInfo)) {
    identityDebug('group identity: skipped', { platform, selfId, sessionId, key })
    return
  }

  const eventName = typeof msg.group_name === 'string' ? msg.group_name : ''
  const eventAvatar = hasUsableAvatar(
    typeof msg.group_avatar === 'string' ? msg.group_avatar : '',
  ) ? (typeof msg.group_avatar === 'string' ? msg.group_avatar : '') : ''
  const generatedAvatar = buildQqGroupAvatar(platform, sessionId)
  identityDebug('group identity: request cache', { platform, selfId, sessionId, guildId, channelId })
  const cacheResult = await requestIdentityCache({
    platform,
    selfId,
    type: 'group',
    id: sessionId,
    guildId,
    channelId,
    name: eventName,
    avatar: eventAvatar || generatedAvatar,
    channelType: msg.channel_type,
  }).catch((): null => null)
  const cached = getObject(cacheResult)
  const cachedName = getString(cached.name)
  const cachedAvatar = hasUsableAvatar(cached.avatar)
    ? getString(cached.avatar)
    : generatedAvatar
  const cachedChannelId = getString(cached.channel_id) || getString(cached.channelId) || channelId
  const cachedGuildId = getString(cached.guild_id) || getString(cached.guildId) || guildId
  if (cachedName || cachedAvatar) {
    const cachedApply = (target: Record<string, unknown>) => {
      if (cachedName) target.group_name = cachedName
      if (cachedAvatar) target.avatar = cachedAvatar
      if (cachedChannelId) target.channel_id = cachedChannelId
      if (cachedGuildId) target.guild_id = cachedGuildId
    }
    cachedApply(session)
    syncGroupIdentity(sessionId, cachedApply)
    updateBotStateGroup(platform, selfId, sessionId, cachedApply)
    markIdentityLookup(key, true, { name: cachedName || sessionId, avatar: cachedAvatar, raw: cached })
    return
  }

  // 后端回源失败时只使用事件自带的字段，不再每次消息都请求 guild/channel
  const name = eventName
  const avatar = eventAvatar || generatedAvatar
  if (!name && !avatar) {
    markIdentityLookup(key, false)
    return
  }

  const applyGroup = (target: Record<string, unknown>) => {
    if (name) target.group_name = name
    if (avatar) target.avatar = avatar
    else if (target.avatar && !hasUsableAvatar(target.avatar)) delete target.avatar
    if (channelId) target.channel_id = channelId
    if (guildId) target.guild_id = guildId
  }
  applyGroup(session)
  syncGroupIdentity(sessionId, applyGroup)
  updateBotStateGroup(platform, selfId, sessionId, applyGroup)
  markIdentityLookup(key, true, { name, avatar, raw: { group_name: name, avatar } })
}

export async function fetchUserIdentity(
  platform: string,
  selfId: string,
  userId: string,
  session: Record<string, unknown> | null,
  msg: Record<string, unknown>,
) {
  if (!userId || userId === '0') return
  const key = identityCacheKey('user', platform, selfId, userId)
  const inflightKey = `user:${key}`
  if (identityInflight.has(inflightKey)) return
  identityInflight.add(inflightKey)
  try {
    if (userId === selfId) {
      const login = getLogins().find((item) => {
        return item.platform === platform && item.selfId === selfId
      })
      if (login) {
        const loginName = login.name || userId
        const loginAvatar = login.avatar || ''
        applyUserIdentity(userId, session, msg, loginName, loginAvatar)
        markIdentityLookup(key, true, {
          name: loginName,
          avatar: loginAvatar,
          raw: {
            id: userId,
            user_id: userId,
            nickname: loginName,
            name: loginName,
            avatar: loginAvatar,
          },
        })
        return
      }
    }
    const cachedInfo = identityInfoCache.get(key)
    if (!hasIdentityData(cachedInfo)) {
      identityDebug('user identity: skipped', {
        platform,
        selfId,
        userId,
      })
      return
    }

    const guildId = getString(msg.guild_id) || getString(msg.group_id)
    const isPrivate = isPrivateMessage(msg)
    const channelId = isPrivate
      ? (getString(msg.channel_id) || userId)
      : ''
    const sender = getObject(msg.sender)
    const senderName = getString(sender.nickname) || getString(sender.card) || getString(sender.name)
    const senderAvatar = hasUsableAvatar(sender.avatar) ? getString(sender.avatar) : ''
    identityDebug('user identity: request cache', { platform, selfId, userId, guildId, channelId, senderName })
    const data = await requestIdentityCache({
      platform,
      selfId,
      type: 'user',
      id: userId,
      guildId,
      channelId: channelId || undefined,
      name: senderName,
      avatar: senderAvatar,
    }).catch((): null => null)
    const root = getObject(data)
    const name = getString(root.name)
      || getString(root.nick)
      || getString(root.nickname)
      || getString(root.username)
    const avatar = hasUsableAvatar(root.avatar) ? getString(root.avatar) : ''
    identityDebug('user identity: cache result', { platform, selfId, userId, name, avatar })
    if (!name && !avatar) {
      markIdentityLookup(key, false)
      return
    }

    const cachedChannelId = getString(root.channel_id) || getString(root.channelId) || channelId
    applyUserIdentity(userId, session, msg, name, avatar, cachedChannelId)
    markIdentityLookup(key, true, { name, avatar, raw: root })
  } finally {
    identityInflight.delete(inflightKey)
  }
}
