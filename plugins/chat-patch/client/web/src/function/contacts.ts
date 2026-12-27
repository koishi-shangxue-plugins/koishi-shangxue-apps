import { dispatch } from './msg';
import { botKey, getActiveBot, request } from './satori';
import { LogType } from './base';
import { useAuthStore } from '../state/auth';
import { useContactStore } from '../state/contact';
import { buildQqGroupAvatar } from './utils/avatarUtil';
import type { UserFriendElem, UserGroupElem } from './elements/information';
import { logger, unsupportedMethods, encodeKeyPart, identityInfoCache, identityCacheKey, getCachedUserAvatar, isActiveBot, login, hasUsableAvatar, contactId, normalizeGroupId, requestContactCache, requestIdentityCache, requestAllBotsCache, appendContactCache, getString, getObject } from './connection-state'

async function loadAllBotsCache() {
  const contactStore = useContactStore()
  const result = await requestAllBotsCache()
  const bots = Array.isArray(getObject(result).bots) ? getObject(result).bots as unknown[] : []
  for (const rawBot of bots) {
    const bot = getObject(rawBot)
    const platform = getString(bot.platform)
    const selfId = getString(bot.selfId)
    if (!platform || !selfId) continue

    const groups = Array.isArray(bot.groups) ? bot.groups as unknown[] : []
    const friends = Array.isArray(bot.friends) ? bot.friends as unknown[] : []
    const groupRaws = groups.map((contact) => {
      const cached = getObject(contact)
      const raw = getObject(cached.raw) || cached
      if (raw.avatar && !hasUsableAvatar(raw.avatar)) delete raw.avatar
      return raw
    })
    const friendRaws = friends.map((contact) => cachedFriendRaw(getObject(contact), contact))
    for (const raw of groupRaws) {
      const id = normalizeGroupId(getString(raw.group_id) || getString(raw.id))
      if (!id) continue
      raw.group_id = id
      const name = getString(raw.group_name) || getString(raw.name)
      const avatar = hasUsableAvatar(raw.avatar)
        ? getString(raw.avatar)
        : buildQqGroupAvatar(platform, id)
      if (avatar) raw.avatar = avatar
      if (!name && !avatar) continue
      identityInfoCache.set(identityCacheKey('group', platform, selfId, id), {
        name,
        avatar,
        raw,
      })
    }
    for (const raw of friendRaws) {
      const id = getString(raw.user_id) || getString(raw.id)
      if (!id) continue
      const name = getString(raw.nickname) || getString(raw.remark) || getString(raw.name)
      const avatar = hasUsableAvatar(raw.avatar) ? getString(raw.avatar) : ''
      if (!name && !avatar) continue
      identityInfoCache.set(identityCacheKey('user', platform, selfId, id), {
        name,
        avatar,
        raw,
      })
    }
    const userList = [...groupRaws, ...friendRaws] as unknown as (UserFriendElem & UserGroupElem)[]

    const state = contactStore.botStates.get(botKey(platform, selfId))
    if (!state || state.userList.length === 0) {
      contactStore.botStates.set(botKey(platform, selfId), {
        userList,
        baseList: state?.baseList ?? [],
        onMsgList: state?.onMsgList ?? [],
      })
    }

    if (isActiveBot({ platform, selfId })) {
      if (groupRaws.length > 0) {
        dispatch({ retcode: 0, data: groupRaws }, 'getGroupList')
      }
      if (friendRaws.length > 0) {
        dispatch({ retcode: 0, data: friendRaws }, 'getFriendList')
      }
    }
  }
}

function buildFriendItem(raw: unknown, data: unknown): Record<string, unknown> {
  const root = getObject(data)
  const user = getObject(root.user) || getObject(root)
  const rawItem = getObject(raw)
  const name = getString(
    user.name
    ?? user.nick
    ?? user.username
    ?? rawItem.name
    ?? rawItem.nickname
    ?? rawItem.remark
    ?? '',
  )
  const avatar = hasUsableAvatar(user.avatar) ? getString(user.avatar) : ''
  const item: Record<string, unknown> = { ...rawItem }
  if (!item.channel_id && item.channelId) item.channel_id = item.channelId
  if (!item.guild_id && item.guildId) item.guild_id = item.guildId
  if (getString(item.guild_id) || getString(item.guildId)) item._groupMember = true
  if (name) {
    item.nickname = name
    item.remark = name
  }
  if (avatar) item.avatar = avatar
  else if (item.avatar && !hasUsableAvatar(item.avatar)) delete item.avatar
  if (item.class_id === undefined) item.class_id = 0
  if (!item.class_name) item.class_name = '我的好友'
  return item
}

function cachedFriendRaw(
  cachedItem: Record<string, unknown>,
  fallback: unknown,
): Record<string, unknown> {
  return buildFriendItem(getObject(cachedItem).raw ?? fallback, {})
}

function asArray(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([
    promise,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
  ])
}

function buildGroupItem(
  raw: unknown,
  data: unknown,
  platform = '',
): Record<string, unknown> {
  const root = getObject(data)
  const guild = getObject(root.guild) || getObject(root)
  const channel = getObject(root.channel)
  const item = { ...getObject(raw) }
  const id = normalizeGroupId(getString(item.group_id) || getString(item.id) || getString(item.guild_id) || '')
  item.group_id = id
  const name = getString(guild.name)
    || getString(channel.name)
    || getString(item.group_name)
    || getString(item.name)
  const avatar = hasUsableAvatar(guild.avatar)
    ? getString(guild.avatar)
    : hasUsableAvatar(channel.avatar)
      ? getString(channel.avatar)
      : hasUsableAvatar(item.avatar)
        ? getString(item.avatar)
        : buildQqGroupAvatar(platform, id)
  if (name) item.group_name = name
  if (avatar) item.avatar = avatar
  else if (item.avatar && !hasUsableAvatar(item.avatar)) delete item.avatar
  const guildId = getString(guild.id)
    || getString(item.guild_id)
    || getString(item.guildId)
    || id
  const channelId = getString(channel.id)
    || getString(item.channel_id)
    || getString(item.channelId)
  if (guildId) item.guild_id = guildId
  if (channelId) item.channel_id = channelId
  return item
}

// 刷新联系人时只替换平台返回的 id/name/avatar，保留消息 session 抄录字段
function applyFriendIdentity(raw: unknown, data: unknown): Record<string, unknown> {
  const cached = getObject(raw)
  const item: Record<string, unknown> = JSON.parse(JSON.stringify(cached)) as Record<string, unknown>
  const rawObj = getObject(item.raw) || cached
  const root = getObject(data)
  const user = getObject(root.user) || root
  const id = getString(user.id)
    || getString(item.id)
    || getString(rawObj.user_id)
    || getString(rawObj.id)
    || ''
  const name = getString(user.name)
    || getString(user.nick)
    || getString(user.nickname)
    || getString(item.name)
    || getString(rawObj.name)
    || getString(rawObj.nickname)
    || getString(rawObj.remark)
    || id
  const avatar = hasUsableAvatar(user.avatar)
    ? getString(user.avatar)
    : hasUsableAvatar(item.avatar)
      ? getString(item.avatar)
      : hasUsableAvatar(rawObj.avatar)
        ? getString(rawObj.avatar)
        : ''
  item.id = id
  item.name = name
  if (avatar) item.avatar = avatar
  else if (item.avatar && !hasUsableAvatar(item.avatar)) delete item.avatar

  const nextRaw: Record<string, unknown> = { ...rawObj }
  nextRaw.id = id
  nextRaw.user_id = id
  if (name) nextRaw.name = name
  if (avatar) nextRaw.avatar = avatar
  item.raw = nextRaw
  return item
}

// 刷新群组时只替换平台返回的 id/name/avatar，保留频道/群 ID 等 session 字段
function applyGroupIdentity(
  raw: unknown,
  data: unknown,
  platform: string,
): Record<string, unknown> {
  const cached = getObject(raw)
  const item: Record<string, unknown> = JSON.parse(JSON.stringify(cached)) as Record<string, unknown>
  const rawObj = getObject(item.raw) || cached
  const root = getObject(data)
  const channel = getObject(root.channel) || root
  const guild = getObject(root.guild)
  const id = normalizeGroupId(
    getString(guild.id)
    || getString(channel.id)
    || getString(item.id)
    || getString(rawObj.group_id)
    || getString(rawObj.id)
    || getString(rawObj.guild_id)
    || '',
  )
  const name = getString(guild.name)
    || getString(channel.name)
    || getString(item.name)
    || getString(rawObj.group_name)
    || getString(rawObj.name)
    || id
  const avatar = hasUsableAvatar(guild.avatar)
    ? getString(guild.avatar)
    : hasUsableAvatar(channel.avatar)
      ? getString(channel.avatar)
      : hasUsableAvatar(item.avatar)
        ? getString(item.avatar)
        : hasUsableAvatar(rawObj.avatar)
          ? getString(rawObj.avatar)
          : buildQqGroupAvatar(platform, id)
  item.id = id
  item.name = name
  if (avatar) item.avatar = avatar
  else if (item.avatar && !hasUsableAvatar(item.avatar)) delete item.avatar

  const nextRaw: Record<string, unknown> = { ...rawObj }
  nextRaw.id = id
  nextRaw.group_id = id
  if (name) {
    nextRaw.name = name
    nextRaw.group_name = name
  }
  if (avatar) nextRaw.avatar = avatar
  item.raw = nextRaw
  return item
}

// 刷新群组时逐个请求 channel.get，并把结果写回缓存和界面
async function fetchGroupProfiles(
  active: { platform: string; selfId: string },
  groups: unknown[],
  updateUi = true,
): Promise<Record<string, unknown>[]> {
  const contactStore = updateUi ? useContactStore() : null
  const processedItems: Record<string, unknown>[] = []

  const processGroup = async (raw: unknown) => {
    const id = contactId(raw)
    if (!id) return
    const rawObj = getObject(raw)
    const guildId = getString(rawObj.guild_id) || getString(rawObj.guildId) || id
    const channelId = getString(rawObj.channel_id) || getString(rawObj.channelId) || id
    const channelData = await withTimeout(
      request('channel.get', { channel_id: channelId, guild_id: guildId }, active).catch((): null => null),
      5000,
    )
    const item = applyGroupIdentity(raw, channelData ?? {}, active.platform)
    processedItems.push(item)
    const itemRaw = getObject(item.raw) ?? item
    identityInfoCache.set(identityCacheKey('group', active.platform, active.selfId, id), {
      name: getString(item.name),
      avatar: hasUsableAvatar(item.avatar) ? getString(item.avatar) : '',
      raw: itemRaw,
    })

    if (updateUi && contactStore) {
      const existing = contactStore.userList.find((contact) => {
        return String(contact.group_id) === id
      })
      if (existing) {
        if (getString(itemRaw.group_name) || getString(itemRaw.name)) {
          existing.group_name = getString(itemRaw.group_name) || getString(itemRaw.name)
        }
        if (hasUsableAvatar(item.avatar)) existing.avatar = getString(item.avatar)
        else if (existing.avatar && !hasUsableAvatar(existing.avatar)) delete existing.avatar
        contactStore.userList = [...contactStore.userList]
      } else {
        dispatch({ retcode: 0, data: [itemRaw] }, 'getGroupList')
      }
    }

    if (updateUi) {
      void withTimeout(appendContactCache('group', item, active), 3000).catch(() => {
        // 单个群组缓存写入失败不阻塞后续请求
      })
    } else {
      await withTimeout(appendContactCache('group', item, active), 3000).catch(() => {
        // 后台缓存写入失败不中断整个机器人
      })
    }
  }

  const batchSize = 30
  for (let start = 0; start < groups.length; start += batchSize) {
    const batchStart = Date.now()
    const batch = groups.slice(start, start + batchSize)
    await Promise.all(batch.map((raw) => processGroup(raw).catch((error: unknown) => {
      logger.add(LogType.ERR, `处理群组身份信息失败: ${String(error)}`)
    })))
    const elapsed = Date.now() - batchStart
    const wait = Math.max(0, 1000 - elapsed)
    if (wait > 0) {
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
  return processedItems
}

async function cacheBotContacts(_bot: { platform: string; selfId: string }) {
  // 联系人缓存已改为收到消息时写入，不再请求 guild.list / friend.list
}

export async function refreshAllBots() {
  const contactStore = useContactStore()
  try {
    const result = await requestAllBotsCache()
    const bots = Array.isArray(getObject(result).bots) ? getObject(result).bots as unknown[] : []
    for (const rawBot of bots) {
      const bot = getObject(rawBot)
      const platform = getString(bot.platform)
      const selfId = getString(bot.selfId)
      if (!platform || !selfId) continue
      const active = { platform, selfId }
      try {
        const groups = Array.isArray(bot.groups) ? bot.groups as unknown[] : []
        const friends = Array.isArray(bot.friends) ? bot.friends as unknown[] : []
        const groupItems = await fetchGroupProfiles(active, groups, false)
        const friendItems = await fetchFriendProfiles(active, friends, false)
        const groupRaws = groupItems.map((item) => getObject(item).raw ?? item)
        const friendRaws = friendItems.map((item) => cachedFriendRaw(getObject(item), item))
        const userList = [...groupRaws, ...friendRaws] as unknown as (UserFriendElem & UserGroupElem)[]
        const key = botKey(platform, selfId)
        const state = contactStore.botStates.get(key)
        contactStore.botStates.set(key, {
          userList,
          baseList: state?.baseList ?? [],
          onMsgList: state?.onMsgList ?? [],
        })
        if (isActiveBot(active)) {
          contactStore.userList = userList
          if (groupRaws.length > 0) {
            dispatch({ retcode: 0, data: groupRaws }, 'getGroupList')
          }
          if (friendRaws.length > 0) {
            dispatch({ retcode: 0, data: friendRaws }, 'getFriendList')
          }
        }
      } catch (error: unknown) {
        logger.add(LogType.ERR, `刷新机器人 ${platform}/${selfId} 联系人失败: ${String(error)}`)
      }
    }
  } catch (error: unknown) {
    logger.add(LogType.ERR, `刷新联系人失败: ${String(error)}`)
  }
}

async function fetchFriendProfiles(
  active: { platform: string; selfId: string },
  friends: unknown[],
  updateUi = true,
): Promise<Record<string, unknown>[]> {
  const contactStore = updateUi ? useContactStore() : null
  const botKey = [active.platform, active.selfId].map(encodeKeyPart).join(':')
  const userGetBlocked = unsupportedMethods.has(`user.get:${botKey}`)
  const processedItems: Record<string, unknown>[] = []

  const processFriend = async (raw: unknown) => {
    const id = contactId(raw)
    if (!id) return
    let data: unknown = {}
    if (!userGetBlocked) {
      try {
        data = await withTimeout(
          request('user.get', { user_id: id }, active).catch((): null => null),
          5000,
        ) ?? {}
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        if (/is not a function|Satori API 返回 500/i.test(message)) {
          if (!unsupportedMethods.has(`user.get:${botKey}`)) {
            unsupportedMethods.add(`user.get:${botKey}`)
            logger.error(
              new Error(message),
              '当前机器人不支持 user.get，已跳过好友身份补充',
            )
          }
        } else {
          logger.add(
            LogType.ERR,
            `获取好友身份信息失败 user.get ${id}: ${message}`,
          )
        }
      }
    }
    const item = applyFriendIdentity(raw, data)
    processedItems.push(item)
    const itemRaw = getObject(item.raw) ?? item
    identityInfoCache.set(identityCacheKey('user', active.platform, active.selfId, id), {
      name: getString(item.name),
      avatar: hasUsableAvatar(item.avatar) ? getString(item.avatar) : '',
      raw: itemRaw,
    })
    if (updateUi && contactStore) {
      const existing = contactStore.userList.find((contact) => {
        return String(contact.user_id) === id
      })
      if (existing) {
        const displayName = getString(item.name)
        if (displayName) {
          existing.nickname = displayName
          existing.remark = displayName
        }
        if (hasUsableAvatar(item.avatar)) existing.avatar = getString(item.avatar)
        contactStore.userList = [...contactStore.userList]
      } else {
        dispatch({ retcode: 0, data: [cachedFriendRaw(item, item)] }, 'getFriendList')
        contactStore.friendLoadedCount += 1
      }
    }
    // 缓存写入不能阻塞身份请求循环，否则第一个好友后就会停住。
    if (updateUi) {
      void withTimeout(appendContactCache('friend', item, active), 3000).catch(() => {
        // 单个缓存写入失败不阻塞后续好友
      })
    } else {
      await withTimeout(appendContactCache('friend', item, active), 3000).catch(() => {
        // 后台缓存写入失败不中断整个机器人
      })
    }
  }

  const batchSize = 30
  for (let start = 0; start < friends.length; start += batchSize) {
    const batchStart = Date.now()
    const batch = friends.slice(start, start + batchSize)
    await Promise.all(batch.map((raw) => processFriend(raw).catch((error: unknown) => {
      logger.add(LogType.ERR, `处理好友身份信息失败: ${String(error)}`)
    })))
    const elapsed = Date.now() - batchStart
    const wait = Math.max(0, 1000 - elapsed)
    if (wait > 0) {
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
  return processedItems
}

async function handleFriendListResponse(
  active: { platform: string; selfId: string },
  friends: unknown[],
) {
  const contactStore = useContactStore()
  const cachePromise = requestContactCache({
    platform: active.platform,
    selfId: active.selfId,
    type: 'friend',
  }).catch(() => ({}))
  const cacheResult = await Promise.race([
    cachePromise,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
  ]) ?? {}
  const cached = Array.isArray(getObject(cacheResult).contacts)
    ? getObject(cacheResult).contacts as unknown[]
    : []
  const cachedMap = new Map<string, Record<string, unknown>>()
  for (const contact of cached) {
    const item = getObject(contact)
    const id = getString(item.id)
    if (id) cachedMap.set(id, item)
  }
  if (!Array.isArray(friends) || friends.length === 0) {
    contactStore.friendLoading = false
    if (cachedMap.size > 0) {
      dispatch({
        retcode: 0,
        data: [...cachedMap.values()].map((contact) => cachedFriendRaw(contact, contact)),
      }, 'getFriendList')
    }
    return
  }
  const remoteCached = friends.filter((item) => cachedMap.has(contactId(item)))
  const missing = friends.filter((item) => !cachedMap.has(contactId(item)))
  const cachedNameIsId = remoteCached.some((item) => {
    const cachedItem = cachedMap.get(contactId(item))
    const raw = cachedFriendRaw(getObject(cachedItem), item)
    const id = String(raw.user_id ?? raw.id ?? '')
    return !raw.nickname || String(raw.nickname) === id
  })

  // 从空列表开始重建，先把已缓存好友放回来。
  contactStore.friendLoading = true
  contactStore.friendLoadedCount = 0
  contactStore.friendTotalCount = friends.length
  contactStore.userList = contactStore.userList.filter((item) => item.group_id)
  if (remoteCached.length > 0) {
    const cachedRaws = remoteCached.map((item) => {
      const cachedItem = cachedMap.get(contactId(item))
      return cachedFriendRaw(getObject(cachedItem), item)
    })
    for (const raw of cachedRaws) {
      dispatch({ retcode: 0, data: [raw] }, 'getFriendList')
      contactStore.friendLoadedCount += 1
      await new Promise((resolve) => setTimeout(resolve, 60))
    }
  }
  try {
    if (missing.length > 0 && !cachedNameIsId) {
      // 本地缓存不完整，只补缺失的好友。
      await fetchFriendProfiles(active, missing)
    } else {
      // 本地缓存完整，或旧缓存里还是 QQ 号时，全量刷新身份信息。
      await fetchFriendProfiles(active, friends)
    }
  } finally {
    contactStore.friendLoading = false
  }
}

export async function loadContactType(
  active: { platform: string; selfId: string },
  item: { type: string; action: string; echo: string },
) {
  // 页面加载只读 LevelDB 缓存；网络请求统一由刷新按钮触发。
  const result = await requestContactCache({
    platform: active.platform,
    selfId: active.selfId,
    type: item.type,
  })
  const contacts = Array.isArray(getObject(result).contacts) ? getObject(result).contacts as unknown[] : []
  if (contacts.length) {
    const isFriend = item.type === 'friend'
    dispatch({
      retcode: 0,
      data: contacts.map((contact) => {
        const cached = getObject(contact)
        return isFriend ? cachedFriendRaw(cached, contact) : cached.raw ?? contact
      }),
    }, item.echo)
  }
}

export async function loadGroupMembersFromCache(groupId: string) {
  const active = getActiveBot()
  if (!active || !groupId || groupId === '0') return
  const authStore = useAuthStore()
  try {
    await loadAllBotsCache()
    const result = await requestContactCache({
      platform: active.platform,
      selfId: active.selfId,
      type: 'member',
      groupId,
    })
    const members = Array.isArray(getObject(result).members)
      ? getObject(result).members as unknown[]
      : []
    const mapped = members.map((contact) => {
      const cached = getObject(contact)
      const raw = getObject(cached.raw) || cached
      const id = getString(raw.user_id) || getString(raw.id)
      const cachedName = getString(cached.name) || getString(cached.nickname)
      const cachedUserAvatar = id
        ? getCachedUserAvatar(active.platform, active.selfId, id)
        : ''
      const avatar = hasUsableAvatar(raw.avatar)
        ? getString(raw.avatar)
        : hasUsableAvatar(cached.avatar)
          ? getString(cached.avatar)
          : cachedUserAvatar
      return {
        user_id: id,
        nickname: getString(raw.nickname) || getString(raw.name) || cachedName || id,
        card: getString(raw.card) || '',
        role: getString(raw.role) || getString(raw.title) || '',
        avatar,
      }
    })
    const selfId = String(active.selfId)
    const hasSelfMember = mapped.some((member) => String(member.user_id) === selfId)
    if (!hasSelfMember) {
      const selfName = String(authStore.loginInfo.nickname ?? authStore.loginInfo.name ?? '')
        || selfId
      const selfAvatar = String(authStore.loginInfo.avatar ?? '')
      mapped.unshift({
        user_id: selfId,
        nickname: selfName,
        card: '',
        role: '',
        avatar: selfAvatar,
      })
      await requestContactCache({
        platform: active.platform,
        selfId,
        type: 'member',
        groupId,
        contacts: [{
          id: selfId,
          name: selfName,
          avatar: selfAvatar || undefined,
          raw: {
            user_id: selfId,
            nickname: selfName,
            card: '',
            avatar: selfAvatar,
          },
        }],
        append: true,
      }).catch((): undefined => undefined)
    }
    const needsIdentity = (member: typeof mapped[number]) => {
      const usableName = (value: string) => Boolean(value)
        && value !== member.user_id
        && !/unknown user|unknown guild|unknown channel/i.test(value)
      const hasName = usableName(member.nickname) || usableName(member.card)
      return !hasName || !hasUsableAvatar(member.avatar)
    }
    await Promise.all(mapped
      .filter((member) => member.user_id && member.user_id !== '0' && needsIdentity(member))
      .map(async (member) => {
        const info = await requestIdentityCache({
          platform: active.platform,
          selfId: active.selfId,
          type: 'user',
          id: member.user_id,
          guildId: groupId,
        }).catch((): null => null)
        const root = getObject(info)
        const name = getString(root.name) || getString(root.nickname) || getString(root.nick) || getString(root.username)
        const avatar = hasUsableAvatar(root.avatar) ? getString(root.avatar) : ''
        if (name && name !== member.user_id) {
          const unusableName = (value: string) => !value
            || value === member.user_id
            || /unknown user|unknown guild|unknown channel/i.test(value)
          if (unusableName(member.nickname)) member.nickname = name
          if (unusableName(member.card)) member.card = name
        }
        if (avatar) member.avatar = avatar
        if (name || avatar) {
          await requestContactCache({
            platform: active.platform,
            selfId: active.selfId,
            type: 'member',
            groupId,
            contacts: [{
              id: member.user_id,
              name: name || member.nickname || member.user_id,
              avatar: avatar || undefined,
              raw: root,
            }],
            append: true,
          }).catch((): undefined => undefined)
        }
      }))
    dispatch({ retcode: 0, data: mapped }, 'getGroupMemberList')
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    logger.add(LogType.ERR, `加载群成员缓存失败: ${message}`)
  }
}

export async function loadContactsFromCache() {
  const current = getActiveBot()
  const active = current ?? (login.platform && login.uin
    ? { platform: login.platform, selfId: String(login.uin) }
    : null)
  if (!active) return
  try {
    await loadAllBotsCache()
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    logger.add(LogType.ERR, `加载全部机器人缓存失败: ${message}`)
  }
}
