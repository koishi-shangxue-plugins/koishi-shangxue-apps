import { compareHistory } from './history-page'
import { buildMsgList, getMsgData, parseMsgList, updateBaseOnMsgList, sendMsgAppendInfo } from '../function/utils/msgUtil';
import { normalizeForwardCard } from '../function/satori-model';
import { getCachedUserAvatar, requestUserAvatar } from './connect';
import { MsgItemElem } from './elements/information';
import { saveMessagesWithSideEffects } from './utils/localHistoryUtil';
import { useAuthStore } from '../state/auth';
import { useContactStore } from '../state/contact';
import { useChatStore } from '../state/chat';
import { useUIStore } from '../state/ui';
import { useSettingsStore } from '../state/settings';
import { findSessionContact, normalizeSessionId, upsertSessionContact } from './utils/sessionUtil';
import { splitSatoriMarkupText, msgPath, formatMessageData } from './message-runtime'

export async function saveMsg(msg: any, append = undefined as undefined | string) {
    const uiStore = useUIStore()
    const authStore = useAuthStore()
    const chatStore = useChatStore()
    const contactStore = useContactStore()
    const settingsStore = useSettingsStore()
    let list = await normalizeMessagesFromPayload(msg)
    if (list != undefined) {
        const historyBeforeTime = Number(uiStore.historyBeforeTime)
        const hasHistoryBeforeTime = Number.isFinite(historyBeforeTime)

        // 检查消息是否是当前聊天的消息
        const firstMsg = list[0]
        const infoList = getMsgData(
            'message_info',
            firstMsg,
            msgPath.message_info,
        )
        if (infoList != undefined) {
            const info = infoList[0]
            const id = info.group_id ?? info.private_id
            if (id != undefined && id != chatStore.chatInfo.show.id) {
                return
            }
        }
        // 将消息中 message 字段为空数组的消息过滤掉
        list = list.filter((item: any) => {
            return item.message.length > 0
        })

        // 上拉历史时按时间戳作为边界（兼容增量/全量两种分页模式）。
        if (hasHistoryBeforeTime && append === 'top') {
            list = list.filter((item: any) => {
                const t = Number(item?.time)
                return Number.isFinite(t) && t <= historyBeforeTime
            })
        }

        // 处于上拉边界过滤时，若结果为空则保留当前列表，避免误清空。
        if (hasHistoryBeforeTime && append === 'top' && list.length < 1) {
            uiStore.historyBeforeTime = undefined
            uiStore.nowGetHistory = false
            return
        }

        // 保存到本地历史
        saveMessagesWithSideEffects(authStore.loginInfo.uin, list)
        // 如果分页不是增量的，就不使用追加
        if (
            append == 'top' &&
            authStore.jsonMap.message_list?.pagerType == 'full'
        ) {
            append = undefined
        }
        // 追加处理
        if (append != undefined) {
            // 没有更旧的消息能加载了，禁用允许加载标志
            if (list.length < 1) {
                uiStore.canLoadHistory = false
                uiStore.historyBeforeTime = undefined
                return
            }
            const merged = mergeMessagesByIdAndTime(chatStore.messageList, list)
            replaceMessageListInPlace(merged)
        } else {
            if (
                settingsStore.sysConfig.enable_local_history &&
                settingsStore.sysConfig.mixed_load_messages !== false
            ) {
                const merged = mergeMessagesByIdAndTime(chatStore.messageList, list)
                replaceMessageListInPlace(merged)
            } else {
                replaceMessageListInPlace(list)
            }
        }
        // 消息后处理
        // PS: 部分消息类型可能需要获取附加内容，在此处进行处理
        chatStore.messageList.forEach((item) => {
            sendMsgAppendInfo(item)
        })
        // 将最新消息同步到会话列表；通过会话 Map 更新以触发 shallowRef 列表刷新。
        const lastMsg =
            chatStore.messageList[chatStore.messageList.length - 1]
        if (lastMsg) {
            const isGroup = chatStore.chatInfo.show.type === 'group'
            const user = findSessionContact(contactStore.userList, chatStore.chatInfo.show.id)
            const sessionId = normalizeSessionId(
                chatStore.chatInfo.show.channel_id
                ?? chatStore.chatInfo.show.id,
            )
            const session = isGroup
                ? user
                : contactStore.baseOnMsgList.get(sessionId) ?? user
            if (session) {
                const preview = formatMessageData(
                    lastMsg,
                    isGroup,
                )
                if (user) Object.assign(user, preview)
                Object.assign(session, preview)
                if (isGroup) {
                    // 群历史同步到联系人列表，同时进入群会话列表
                    contactStore.userList = upsertSessionContact(contactStore.userList, session)
                } else if (session._groupMember) {
                    session._groupMember = false
                }
                contactStore.baseOnMsgList.set(sessionId, session)
                updateBaseOnMsgList()
            }
        }

        if (hasHistoryBeforeTime) {
            uiStore.historyBeforeTime = undefined
        }
    }
}

async function normalizeMessagesFromPayload(payload: any): Promise<any[] | undefined> {
    const rawList = getMsgData('message_list', payload, msgPath.message_list)
    return getMessageList(rawList)
}

export async function normalizeMessagesForPreview(payload: any): Promise<any[]> {
    const authStore = useAuthStore()
    const map = authStore.jsonMap

    if (
        payload &&
        payload.post_type === 'message' &&
        Array.isArray(payload.message)
    ) {
        const directList = parseMsgList(
            [payload],
            map?.message_list?.type ?? '$',
            map?.message_value,
        )

        if (directList.length === 0) return []
        return Promise.all(directList.map((item) => msgPreprocess(item)))
    }

    if (!map?.message_list) return []

    let rawList = getMsgData('message_list', payload, map.message_list)
    if (rawList == undefined) {
        rawList = getMsgData(
            'message_list',
            buildMsgList([payload]),
            map.message_list,
        )
    }
    if (rawList == undefined) return []

    const list = parseMsgList(
        rawList,
        map.message_list.type,
        map.message_value,
    )
    if (list.length === 0) return []

    if (map.message_list.order === 'reverse') {
        list.reverse()
    }

    list.forEach((item: any) => {
        if (!item.post_type) {
            item.post_type = 'message'
        }
    })

    return Promise.all(list.map((item) => msgPreprocess(item)))
}

export function normalizeNewIncomingMessage(data: any): any[] {
    let list = getMsgData(
        'message_list',
        buildMsgList([data]),
        msgPath.message_list,
    )

    if (list == undefined) return []

    list = parseMsgList(
        list,
        msgPath.message_list.type,
        msgPath.message_value,
    )
    return list
}

export function insertHistorySegmentAtAnchor(
    current: any[],
    anchorMsgId: string,
    segment: any[],
): any[] {
    const insertIdx = current.findIndex((m) => m.message_id === anchorMsgId)
    if (insertIdx === -1) return current

    const existingIds = new Set(current.map((m) => normalizeMessageId(m.message_id)))
    const newMsgs = segment.filter((m) => !existingIds.has(normalizeMessageId(m.message_id)))
    if (newMsgs.length === 0) return current

    const merged = [
        ...current.slice(0, insertIdx),
        ...newMsgs,
        ...current.slice(insertIdx),
    ]
    return mergeMessagesByIdAndTime([], merged)
}

function normalizeMessageId(id: unknown): string {
    if (id === null || id === undefined) return ''
    return String(id)
}

function getMessageTimestamp(msg: any): number {
    const t = Number(msg?.time)
    return Number.isFinite(t) ? t : 0
}

function buildFallbackMessageKey(msg: any): string {
    const local = msg?.time_ms ?? msg?.local_time ?? msg?.timestamp_ms ?? ''
    const seq = local || (msg?.message_seq ?? msg?.seq_id ?? msg?.seq ?? msg?.sn ?? '')
    const sender = msg?.sender?.user_id ?? msg?.user_id ?? msg?.sender_id ?? ''
    const ts = getMessageTimestamp(msg)
    return `${ts}|${sender}|${seq}`
}

function compareMessageOrder(a: any, b: any): number {
    if (a?.historyKey && b?.historyKey) return compareHistory(a, b)
    const localA = Number(a?.time_ms ?? a?.local_time ?? a?.timestamp_ms ?? 0)
    const localB = Number(b?.time_ms ?? b?.local_time ?? b?.timestamp_ms ?? 0)
    if (localA > 0 && localB > 0 && localA !== localB) {
        return localA - localB
    }

    const ta = getMessageTimestamp(a)
    const tb = getMessageTimestamp(b)
    if (ta !== tb) return ta - tb

    const sa = Number(a?.message_seq ?? a?.seq_id ?? a?.seq ?? a?.sn)
    const sb = Number(b?.message_seq ?? b?.seq_id ?? b?.seq ?? b?.sn)
    if (Number.isFinite(sa) && Number.isFinite(sb) && sa !== sb) {
        return sa - sb
    }

    const ia = normalizeMessageId(a?.message_id)
    const ib = normalizeMessageId(b?.message_id)
    if (ia === ib) return 0
    const na = Number(ia)
    const nb = Number(ib)
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) {
        return na - nb
    }
    // 同秒且没有可靠序列时保持平台返回顺序，避免按随机 message_id 打乱
    return 0
}

function getImageSegments(msg: any): any[] {
    if (!Array.isArray(msg?.message)) return []
    return msg.message.filter((seg: any) => seg?.type === 'image')
}

function hasImageMessage(msg: any): boolean {
    return getImageSegments(msg).length > 0
}

function hasResolvableImageSource(msg: any): boolean {
    const imgs = getImageSegments(msg)
    if (imgs.length === 0) return false
    return imgs.every((seg: any) => {
        const url = typeof seg?.url === 'string' ? seg.url : ''
        const file = typeof seg?.file === 'string' ? seg.file : ''
        if (url.length > 0) return true
        if (file.length > 0) return true
        return false
    })
}

function shouldReplaceDuplicateMessage(existing: any, incoming: any): boolean {
    const settingsStore = useSettingsStore()
    if (!hasImageMessage(incoming)) return false
    if (existing?._from_local_db !== true) return false

    // 关闭本地图片缓存时，在线同 id 图片消息应覆盖本地消息。
    if (settingsStore.sysConfig.disable_local_history_image_cache === true) {
        return true
    }

    // 图片缓存开启但本地消息图片字段不完整时，也允许在线覆盖修复。
    return !hasResolvableImageSource(existing) && hasResolvableImageSource(incoming)
}

function mergeMessagesByIdAndTime(current: any[], incoming: any[]): any[] {
    if (incoming.length === 0) return [...current]
    if (current.length === 0) {
        const firstPass = [...incoming]
        firstPass.sort(compareMessageOrder)
        return firstPass
    }

    const idSet = new Set<string>()
    const idIndexMap = new Map<string, number>()
    const fallbackSet = new Set<string>()
    const merged: typeof current = []

    for (const msg of current) {
        merged.push(msg)
        const id = normalizeMessageId(msg?.message_id)
        if (id) {
            idSet.add(id)
            idIndexMap.set(id, merged.length - 1)
        } else {
            fallbackSet.add(buildFallbackMessageKey(msg))
        }
    }

    for (const msg of incoming) {
        const id = normalizeMessageId(msg?.message_id)
        if (id) {
            if (idSet.has(id)) {
                const idx = idIndexMap.get(id)
                if (idx !== undefined && shouldReplaceDuplicateMessage(merged[idx], msg)) {
                    merged[idx] = msg
                }
                continue
            }
            idSet.add(id)
            merged.push(msg)
            idIndexMap.set(id, merged.length - 1)
            continue
        }

        const fallbackKey = buildFallbackMessageKey(msg)
        if (fallbackSet.has(fallbackKey)) continue
        fallbackSet.add(fallbackKey)
        merged.push(msg)
    }

    merged.sort(compareMessageOrder)
    return merged
}

export function replaceMessageListInPlace(next: any[]) {
    const chatStore = useChatStore()
    chatStore.messageList.splice(0, chatStore.messageList.length, ...next)
}

export async function getMessageList(
    list: any[] | undefined,
    options?: { platform?: string; selfId?: string },
) {
    if (!list) return undefined

    list = parseMsgList(
        list,
        msgPath.message_list.type,
        msgPath.message_value,
    )
    list.forEach((item) => {
        if (Array.isArray(item.message)) item.message = splitSatoriMarkupText(item.message)
    })
    // 倒序处理
    if (msgPath.message_list.order === 'reverse') {
        list.reverse()
    }
    list.sort(compareMessageOrder)
    // 检查必要字段
    list.forEach((item: any) => {
        if (!item.post_type) {
            item.post_type = 'message'
        }
    })
    const authStore = useAuthStore()
    const platform = String(options?.platform || authStore.loginInfo.platform || '')
    const selfId = String(options?.selfId || authStore.loginInfo.uin || '')
    list.forEach((item: any) => {
        const sender = item.sender
        const userId = String(sender?.user_id ?? item.user_id ?? item.sender_id ?? '')
        if (!userId) return
        const avatar = getCachedUserAvatar(platform, selfId, userId)
        if (avatar && sender) {
            sender.avatar = avatar
        } else {
            requestUserAvatar(platform, selfId, userId, item)
        }
    })
    return Promise.all(list.map((item) => msgPreprocess(item, options)))
}

// 只识别转发卡片，展示时再加载当前层，避免递归请求嵌套消息。
export async function msgPreprocess(
    msg: any,
    options?: { platform?: string; selfId?: string },
): Promise<any> {
    if (!Array.isArray(msg.message)) return msg
    msg.message = splitSatoriMarkupText(msg.message).map(normalizeForwardCard)
    if (options && msg.message.some((item: MsgItemElem) => item.type === 'forward')) {
        msg.platform ||= options.platform
        msg.self_id ||= options.selfId
    }

    //#region == lgr 商场表情 =============================
    // 过滤掉mface后面尾随的字符串
    const filter: any[] = []
    for (let id = 0; id < msg.message.length; id++) {
        const seg = msg.message[id]
        filter.push(seg)
        if (seg.type === 'mface') id++
    }
    msg.message = filter
    //#endregion
    return msg
}
