import app from '../main';
import { getMsgData, getMsgRawTxt, hasAtMe, updateBaseOnMsgList, updateLastestHistory } from '../function/utils/msgUtil';
import { parseSatoriMarkup } from '../function/satori-model';
import { getViewTime } from '../function/utils/systemUtil';
import { updateMenu } from '../function/utils/appUtil';
import { reactive } from 'vue';
import { PopInfo, Logger, LogType } from './base';
import { Connector } from './connect';
import { UserFriendElem, UserGroupElem, type Session } from './elements/information';
import { ensurePinyinLoaded, getPinyin, isPinyinReady } from './utils/pinyin';
import { useAuthStore } from '../state/auth';
import { useContactStore } from '../state/contact';
import { useChatStore } from '../state/chat';
import { useConnectionStore } from '../state/connection';
import { useSettingsStore } from '../state/settings';
import { getSessionId, getMissingGroupPreviewSessions, mergeEarlySessionContacts, normalizeGroupId, normalizeSessionId } from './utils/sessionUtil';

const SATORI_MARKUP_PATTERN = /(?:<|&(?:amp;)?lt;)(?:img|image|audio|video|file|mface|face|faceType|quote|at|forward|json|xml|markdown|keyboard|p|br|i18n|a|text|sharp)(?:\s|\/|>|&(?:amp;)?gt;)/i

export function splitSatoriMarkupText(message: any[]): any[] {
    return message.flatMap((segment) => {
        if (
            segment?.type === 'text' &&
            typeof segment.text === 'string' &&
            SATORI_MARKUP_PATTERN.test(segment.text)
        ) {
            return parseSatoriMarkup(segment.text)
        }
        return [segment]
    })
}

export const popInfo = new PopInfo()
// eslint-disable-next-line
const msgPaths = import.meta.glob("../assets/pathMap/*.yaml", { eager: true })
// 取出包含 Lagrange.OneBot.yaml 的那条
const msgPathAt = Object.keys(msgPaths).find((item) => {
    return item.indexOf('Lagrange.OneBot.yaml') > 0
})
export let msgPath = {} as { [key: string]: any }

export function replaceMessagePaths(paths: typeof msgPath) {
    msgPath = paths
}

if (msgPathAt != undefined) {
    msgPath = (msgPaths[msgPathAt] as { default: typeof msgPath }).default
}

export function getDataObject(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null
        ? value as Record<string, unknown>
        : {}
}

export function getString(value: unknown): string {
    if (value === null || value === undefined) return ''
    return typeof value === 'string' ? value : String(value)
}

// 其他 tag
let listLoadTimes = 0
export const logger = new Logger()
export const heartbeat = { first: -1, interval: -1 }

const MILLISECONDS_PER_SECOND = 1000
const META_EVENT_WATCHDOG = {
    // Give one missed heartbeat plus a small network/main-thread grace window before forcing a disconnect.
    timeoutMultiplier: 2,
    graceSeconds: 5,
}
let loginWaveTimer: any = null

export function setLoginWaveTimer(timer: any) {
    loginWaveTimer = timer
}

export function clearLoginWaveTimer() {
    if (loginWaveTimer !== null) {
        clearInterval(loginWaveTimer)
        loginWaveTimer = null
    }
}

export const groupPreviewHydrator = (() => {
    const intervalMs = 150
    let queue: Session[] = []
    let timer: ReturnType<typeof setTimeout> | undefined

    function stop() {
        if (timer) clearTimeout(timer)
        timer = undefined
    }

    function tick() {
        timer = undefined
        const contactStore = useContactStore()
        const session = queue.shift()
        if (session) {
            const sessionId = getSessionId(session)
            if (
                sessionId !== 0 &&
                sessionId !== '' &&
                !session.time &&
                !session.raw_msg &&
                !contactStore.baseOnMsgList.has(normalizeSessionId(sessionId))
            ) {
                // userList 与 baseOnMsgList 共享同一个会话对象；历史响应会原地补全预览。
                contactStore.baseOnMsgList.set(normalizeSessionId(sessionId), session)
                updateLastestHistory(session)
            }
        }

        if (queue.length > 0) {
            timer = setTimeout(tick, intervalMs)
        }
    }

    function start() {
        if (!timer && queue.length > 0) tick()
    }

    return {
        scheduleMissingSessions() {
            const contactStore = useContactStore()
            const settingsStore = useSettingsStore()
            if (settingsStore.sysConfig.session_display_mode !== 'all') return

            const queuedIds = new Set(queue.map((item) => normalizeSessionId(getSessionId(item))))
            getMissingGroupPreviewSessions(
                contactStore.userList,
                contactStore.baseOnMsgList,
            ).forEach((item) => {
                const sessionId = normalizeSessionId(getSessionId(item))
                if (!queuedIds.has(sessionId)) {
                    queue.push(item)
                    queuedIds.add(sessionId)
                }
            })
            start()
        },
        reset() {
            stop()
            queue = []
        },
    }
})()

function resolveContactPinyinName(item: UserFriendElem | UserGroupElem) {
    if ((item as UserFriendElem).group_id) {
        return (item as UserFriendElem).group_name ?? ''
    }
    return `${(item as UserGroupElem).nickname ?? ''},${(item as UserGroupElem).remark ?? ''}`
}

export function resolvePinyinFirstChar(value: string) {
    return getPinyin(value)
        .main
        .at(0)
        ?.substring(0, 1)
        .toUpperCase() ?? ' '
}

function sortContactListByPinyin<T extends UserFriendElem | UserGroupElem>(list: T[]) {
    list.sort((a, b) => {
        if (a.py_start && b.py_start) {
            return a.py_start.charCodeAt(0) - b.py_start.charCodeAt(0)
        }
        return 0
    })
}

function buildPinyinForContacts(
    list: (UserFriendElem | UserGroupElem)[],
    startIndex = 0,
    onDone?: () => void,
) {
    if (!isPinyinReady()) {
        onDone?.()
        return
    }

    const batchSize = 100
    const endIndex = Math.min(startIndex + batchSize, list.length)

    for (let index = startIndex; index < endIndex; index++) {
        const item = list[index]
        item.py_name = getPinyin(resolveContactPinyinName(item))
        item.py_start = item.py_name.main.at(0)?.substring(0, 1).toUpperCase() ?? ' '
    }

    if (endIndex >= list.length) {
        onDone?.()
        return
    }

    setTimeout(() => {
        buildPinyinForContacts(list, endIndex, onDone)
    }, 0)
}

function hydrateContactPinyinLater(list: (UserFriendElem | UserGroupElem)[]) {
    const contactStore = useContactStore()

    const applyHydration = () => {
        buildPinyinForContacts(list, 0, () => {
            sortContactListByPinyin(list)
            contactStore.userList = [...contactStore.userList]
        })
    }

    if (isPinyinReady()) {
        applyHydration()
        return
    }

    void ensurePinyinLoaded().then((loaded) => {
        if (!loaded) return
        applyHydration()
    })
}

export function clearMetaEventWatchdog() {
    const connectionStore = useConnectionStore()
    if (connectionStore.metaEventWatchTimer) {
        clearTimeout(connectionStore.metaEventWatchTimer)
        connectionStore.metaEventWatchTimer = undefined
    }
    connectionStore.metaEventTimeoutTriggered = false
}

export function refreshMetaEventWatchdog(intervalSeconds: number) {
    if (intervalSeconds <= 0) return

    const connectionStore = useConnectionStore()
    if (connectionStore.metaEventWatchTimer) {
        clearTimeout(connectionStore.metaEventWatchTimer)
    }

    const timeoutSeconds = Math.ceil(
        Math.max(
            intervalSeconds * META_EVENT_WATCHDOG.timeoutMultiplier,
            intervalSeconds + META_EVENT_WATCHDOG.graceSeconds,
        ),
    )

    connectionStore.metaEventTimeoutTriggered = false
    connectionStore.metaEventWatchTimer = setTimeout(() => {
        if (connectionStore.metaEventTimeoutTriggered) return
        connectionStore.metaEventTimeoutTriggered = true
        connectionStore.metaEventWatchTimer = undefined
        logger.add(LogType.WS, '心跳包超时，准备断开连接')
        Connector.forceDisconnect('心跳包超时')
    }, timeoutSeconds * MILLISECONDS_PER_SECOND)
}

function getObservedHeartbeatIntervalSeconds(msg: { [key: string]: any }) {
    const currentHeartbeatTimeSeconds = Number(msg.time)
    if (
        heartbeat.first > 0 &&
        Number.isFinite(currentHeartbeatTimeSeconds) &&
        currentHeartbeatTimeSeconds > heartbeat.first
    ) {
        return currentHeartbeatTimeSeconds - heartbeat.first
    }

    return -1
}

export function getHeartbeatIntervalSeconds(msg: { [key: string]: any }) {
    // OneBot heartbeat `interval` is reported in milliseconds; `time` is a Unix timestamp in seconds.
    const reportedIntervalMilliseconds = Number(msg.interval)
    if (Number.isFinite(reportedIntervalMilliseconds) && reportedIntervalMilliseconds > 0) {
        return reportedIntervalMilliseconds / MILLISECONDS_PER_SECOND
    }

    return getObservedHeartbeatIntervalSeconds(msg)
}

// ==========================================

export function saveUser(msg: { [key: string]: any }, type: string) {
    const authStore = useAuthStore()
    const contactStore = useContactStore()
    const settingsStore = useSettingsStore()
    listLoadTimes++
    let list: any[] | undefined
    const payload = getDataObject(msg)
    if (Array.isArray(payload.data)) {
        list = payload.data
    } else if (msgPath.user_list) {
        list = getMsgData('user_list', msg, msgPath.user_list)
    } else {
        switch (type) {
            case 'friend':
                list = getMsgData('friend_list', msg, msgPath.friend_list)
                if (list)
                    // 根据 user_id 去重
                    list = list.filter((item, index, arr) => {
                        return (
                            arr.findIndex((item2) => {
                                return item2.user_id == item.user_id
                            }) == index
                        )
                    })
                break
            case 'group':
                list = getMsgData('group_list', msg, msgPath.group_list)
                if (list)
                    // 根据 group_id 去重
                    list = list.filter((item, index, arr) => {
                        return (
                            arr.findIndex((item2) => {
                                const channelA = String(item2.channel_id ?? item2.channelId ?? '')
                                const channelB = String(item.channel_id ?? item.channelId ?? '')
                                const groupA = String(item2.group_id ?? item2.id ?? item2.guild_id ?? '')
                                const groupB = String(item.group_id ?? item.id ?? item.guild_id ?? '')
                                if (channelA && channelB) {
                                    return normalizeGroupId(channelA) === normalizeGroupId(channelB)
                                }
                                if (channelA || channelB) {
                                    return normalizeGroupId(channelA || channelB)
                                        === normalizeGroupId(groupA || groupB)
                                }
                                return normalizeGroupId(groupA) === normalizeGroupId(groupB)
                            }) == index
                        )
                    })
                break
        }
    }
    if (list != undefined) {
        list = list.filter((item) => {
            const id = item.user_id ?? item.group_id
            return id !== undefined && id !== null && String(id) !== '0'
        })
    }
    if (list != undefined) {
        const groupNames = {} as { [key: number]: string }
        list.forEach((item, index) => {
            if (item.group_name == null || item.group_name == undefined) {
                item.group_name = ''
            }
            if (list?.[index]) {
                list[index].py_name = { main: [], short: [] }
                list[index].py_start = ' '
            }
            // 构建分类
            if (type == 'friend') {
                if (item.class_id != undefined && item.class_name) {
                    if (typeof item.class_name == 'string') {
                        groupNames[item.class_id] = item.class_name
                    } else {
                        groupNames[item.class_id] = item.class_name[0]
                    }
                }
                delete item.group_name
            } else {
                delete item.class_id
                delete item.class_name
            }
        })
        if (Object.keys(groupNames).length > 0) {
            // 把 groupNames 处理为 { class_id: number, class_name: string }[]
            const groupNamesList = [] as {
                class_id: number
                class_name: string
            }[]
            for (const key in groupNames) {
                groupNamesList.push({
                    class_id: Number(key),
                    class_name: groupNames[key],
                })
            }
            saveClassInfo(groupNamesList)
        } else if (type == 'friend') {
            // Satori 的好友接口不返回分组时，统一归入“我的好友”
            settingsStore.classes = [{
                class_id: 0,
                class_name: '我的好友',
                sort_id: 0,
            }]
        }
        if (isPinyinReady()) {
            buildPinyinForContacts(list)
        } else {
            hydrateContactPinyinLater(list)
        }
        sortContactListByPinyin(list)
        // 实时消息可能比联系人列表更早到达；用真实联系人资料接管临时会话，保留预览状态。
        const didMergeEarlySessions = mergeEarlySessionContacts(
            list,
            contactStore.baseOnMsgList,
        )
        const sessionDedupKey = (item: any): string => {
            const channel = String(item.channel_id ?? item.channelId ?? '')
            const group = String(item.group_id ?? '')
            const user = String(item.user_id ?? '')
            if (channel) return normalizeSessionId(channel)
            if (group) return normalizeSessionId(group)
            return normalizeSessionId(user)
        }
        const existingIds = new Set(contactStore.userList.map(sessionDedupKey))
        const freshList = list.filter((item) => {
            return !existingIds.has(sessionDedupKey(item))
        })
        const mergedContacts = [...contactStore.userList, ...freshList] as (UserFriendElem & UserGroupElem)[]
        const userMap = new Map<string, UserFriendElem & UserGroupElem>()
        for (const item of mergedContacts) {
            const key = sessionDedupKey(item)
            const existing = userMap.get(key)
            if (existing) {
                const pyName = existing.py_name
                const pyStart = existing.py_start
                Object.assign(existing, item)
                if (pyName) existing.py_name = pyName
                if (pyStart) existing.py_start = pyStart
                userMap.set(key, existing)
            } else {
                userMap.set(key, item)
            }
        }
        contactStore.userList = [...userMap.values()]
        if (
            settingsStore.sysConfig.session_display_mode === 'all' ||
            didMergeEarlySessions
        ) {
            updateBaseOnMsgList()
        }
        // 刷新置顶列表
        const info = settingsStore.sysConfig.top_info as {
            [key: string]: number[]
        } | null
        if (info != null) {
            const topList = info[authStore.loginInfo.uin]
            if (topList !== undefined) {
                list.forEach((item) => {
                    const id = Number(
                        item.user_id ? item.user_id : item.group_id,
                    )
                    if (topList.indexOf(id) >= 0) {
                        item.always_top = true
                        // 判断它在不在消息列表里
                        if (contactStore.baseOnMsgList.get(normalizeSessionId(id)) == undefined) {
                            contactStore.baseOnMsgList.set(normalizeSessionId(id), item)
                            // 给它获取一下最新的一条消息
                            // 给置顶的用户刷新最新一条的消息用于显示
                            contactStore.userList.forEach((item) => {
                                if (item.always_top) {
                                    updateLastestHistory(item)
                                }
                            })
                        }
                    }
                })
            }
        }
        // 更新菜单
        updateMenu({
            parent: 'account',
            id: 'userList',
            action: 'label',
            value: app.config.globalProperties.$t('用户列表（{count}）', {
                count: contactStore.userList.length,
            }),
        })
    }
    // 如果获取次数大于 0 并且是双数，刷新一下历史会话
    if (listLoadTimes > 0 && listLoadTimes % 2 == 0) {
        // 获取最近的会话
        if (authStore.jsonMap.recent_contact)
            Connector.send(
                authStore.jsonMap.recent_contact.name,
                {},
                'getRecentContact',
            )
    }
    // 如果是分离式的好友列表，继续获取分类信息
    if (type == 'friend' && authStore.jsonMap.friend_category) {
        Connector.send(
            authStore.jsonMap.friend_category.name,
            {},
            'getFriendCategory',
        )
    }
}

export function saveClassInfo(
    list: { class_id: number; class_name: string; sort_id?: number }[],
) {
    const settingsStore = useSettingsStore()
    if (list[0].sort_id != undefined) {
        // 如果有 sort_id，按 sort_id 排序，从小到大
        list.sort((a, b) => {
            if (a.sort_id && b.sort_id) return a.sort_id - b.sort_id
            else return 0
        })
    } else {
        // 按 class_id 排序
        list.sort((a, b) => {
            return a.class_id - b.class_id
        })
    }

    settingsStore.classes = list
}

// ==============================================================

export function formatMessageData(data: any, isGroup: boolean) {
    const name = data.sender?.card && data.sender.card !== '' ? data.sender.card : data.sender?.nickname
    const raw = getMsgRawTxt(data) || data.raw_message || ''
    const rawTime = Number(data.time)
    const time = Number.isFinite(rawTime) && rawTime > 0 ? getViewTime(rawTime) : Date.now()

    return {
        message_id: data.message_id,
        raw_msg: isGroup && name ? `${name}: ${raw}` : raw,
        highlight: hasAtMe(data) ? '[有人@你]' : undefined,
        time,
        raw_msg_base: raw,
    }
}

// 重置 Runtime，但是保留应用设置之类已经加载好的应用内容
export function resetRimtime(resetAll = false) {
    heartbeat.first = -1
    heartbeat.interval = -1
    clearMetaEventWatchdog()
    groupPreviewHydrator.reset()
    if (resetAll) {
        // Reset auth store
        const authStore = useAuthStore()
        authStore.loginInfo = reactive({})
        authStore.botInfo = reactive({})
        // Reset contact store
        const contactStore = useContactStore()
        contactStore.userList = reactive([])
        contactStore.showList = reactive([])
        contactStore.systemNoticesList = reactive([])
        contactStore.baseOnMsgList = reactive(new Map())
        contactStore.onMsgList = reactive([])
        contactStore.groupAssistList = reactive([])
        // Reset chat store
        const chatStore = useChatStore()
        chatStore.chatInfo = reactive({
            show: { type: '', id: 0, name: '', avatar: '' },
            info: {
                group_info: {},
                user_info: {},
                me_info: {},
                group_members: [],
                group_files: {},
                group_sub_files: {},
                jin_info: { list: [] as { [key: string]: any }[], pages: 0 },
            },
        })
        chatStore.messageList = []
        // Reset connection store
        const connectionStore = useConnectionStore()
        connectionStore.heartbeatTime = -1
        connectionStore.oldHeartbeatTime = -1
        connectionStore.lastHeartbeatTime = -1
        connectionStore.backTimes = 0
    }
}
