import FileDownloader from 'js-file-downloader';
import { Logger, PopInfo } from '../../function/base';
import { Connector, loadChatHistoryFromCache, refreshAllBots } from '../../function/connect';
import { BaseChatInfoElem } from '../../function/elements/information';
import { useAuthStore } from '../../state/auth';
import { useContactStore } from '../../state/contact';
import { useChatStore } from '../../state/chat';
import { useUIStore } from '../../state/ui';
import { useSettingsStore } from '../../state/settings';
import { nextTick } from 'vue';
import { dbGetLatest } from './localHistoryUtil';
import { backend } from '../../runtime/backend';

export const popInfo = new PopInfo()
export const logger = new Logger()

function encodeKeyPart(value: unknown): string {
    return encodeURIComponent(String(value ?? ''))
}

const HISTORY_INITIAL_LIMIT = 100
let historyRequestId = 0

function chatTargetKey(type: unknown, id: unknown, channelId: unknown): string {
    return `${String(type ?? '')}:${String(id ?? '')}:${String(channelId ?? '')}`
}

/**
 * 滚动到目标消息（不自动加载）
 * @param seqName DOM 名（chat-xx）
 */
export function scrollToMsg(seqName: string, showAnimation: boolean, showHighlight = true): boolean {
    const msg = document.getElementById(seqName)
    if (msg) {
        const pan = document.getElementById('msgPan')
        if (pan !== null) {
            if (showAnimation === false) {
                pan.style.scrollBehavior = 'unset'
            } else {
                pan.style.scrollBehavior = 'smooth'
            }
            pan.scrollTop = msg.offsetTop - msg.offsetHeight + 10
            pan.style.scrollBehavior = 'smooth'
            if (showHighlight) {
                msg.style.transition = 'background 1s'
                msg.style.background = 'rgba(0, 0, 0, 0.06)'
                setTimeout(() => {
                    msg.style.background = 'unset'
                    setTimeout(() => {
                        msg.style.transition = 'background .3s'
                    }, 1100)
                }, 3000)
            }
            return true
        }
    }
    return false
}

/**
 * 打开链接
 * @param url 链接
 * @param external 是否外部打开
 */
export function openLink(url: string) {
    // 判断是不是 Electron，是的话打开内嵌 iframe
    if (backend.isDesktop()) {
        const shell = window.electron?.shell
        if (shell) {
            shell.openExternal(url)
        } else {
            backend.call('', 'sys:openInBrowser', false, backend.unProxyUrl(url))
        }
    } else {
        window.open(url)
    }
}

/**
 * 加载历史消息
 * @param info 聊天基本信息
 */
export async function loadHistory(info: BaseChatInfoElem) {
    const authStore = useAuthStore()
    const chatStore = useChatStore()
    const settingsStore = useSettingsStore()
    const uiStore = useUIStore()
    const requestId = ++historyRequestId
    const targetKey = chatTargetKey(info.type, info.id, info.channel_id)
    const isStale = () => {
        return requestId !== historyRequestId
            || targetKey !== chatTargetKey(
                chatStore.chatInfo.show.type,
                chatStore.chatInfo.show.id,
                chatStore.chatInfo.show.channel_id,
            )
    }
    uiStore.nowGetHistory = false
    uiStore.historyBeforeTime = undefined
    uiStore.canLoadHistory = true
    uiStore.loadHistoryFail = false
    chatStore.messageList = []
    const channelId = String(info.channel_id ?? info.id ?? '')
    const cacheKey = [authStore.loginInfo.platform, authStore.loginInfo.uin, channelId].map(encodeKeyPart).join(':')
    const sessionCached = chatStore.sessionMessageCache.get(cacheKey)
    if (sessionCached?.length && !isStale()) {
        chatStore.messageList = [...sessionCached]
    }
    // 本地有数据时立即显示，同时仍发网络请求以获取最新消息（避免遗漏）
    if (
        settingsStore.sysConfig.enable_local_history &&
        settingsStore.sysConfig.mixed_load_messages !== false
    ) {
        const localMsgs = await dbGetLatest(
            authStore.loginInfo.uin,
            channelId,
            20,
        )
        if (localMsgs.length > 0 && !isStale()) {
            chatStore.messageList = localMsgs
        }
    }
    if (isStale()) return
    try {
        const cachedMessages = await loadChatHistoryFromCache({
            platform: String(authStore.loginInfo.platform ?? ''),
            selfId: String(authStore.loginInfo.uin ?? ''),
            channelId,
            limit: HISTORY_INITIAL_LIMIT,
        })
        if (isStale()) return
        if (cachedMessages.length > 0) {
            const mergedMap = new Map<string, any>()
            for (const msg of chatStore.messageList) {
                const id = String(msg?.message_id ?? msg?.fake_message_id ?? '')
                if (id && !mergedMap.has(id)) mergedMap.set(id, msg)
            }
            for (const msg of cachedMessages) {
                const id = String(msg?.message_id ?? msg?.fake_message_id ?? '')
                if (id && !mergedMap.has(id)) mergedMap.set(id, msg)
            }
            const merged = [...mergedMap.values()]
            merged.sort((a, b) => {
                const timeA = Number(a?.local_time ?? a?.timestamp_ms ?? a?.time_ms ?? 0)
                    || Number(a?.time ? Number(a.time) * 1000 : 0)
                const timeB = Number(b?.local_time ?? b?.timestamp_ms ?? b?.time_ms ?? 0)
                    || Number(b?.time ? Number(b.time) * 1000 : 0)
                if (timeA && timeB && timeA !== timeB) return timeA - timeB
                const seqA = Number(a?.message_seq ?? a?.seq_id ?? a?.seq ?? 0)
                const seqB = Number(b?.message_seq ?? b?.seq_id ?? b?.seq ?? 0)
                if (Number.isFinite(seqA) && Number.isFinite(seqB) && seqA !== seqB) {
                    return seqA - seqB
                }
                return 0
            })
            chatStore.messageList = merged.slice(-HISTORY_INITIAL_LIMIT)
        }
    } catch (error) {
        logger.error(error as Error, '[LocalHistory] 加载聊天记录缓存失败')
    }
}

/**
 * 重新加载用户列表
 */
export function reloadUsers() {
    // 加载用户列表
    void refreshAllBots()
}

/**
* 获取 Cookie
*/
export function reloadCookies(domain = 'qun.qq.com') {
    Connector.send(
        'get_cookies',
        { domain: domain },
        'getCookies_' + domain,
    )
}

/**
 * 通过用户和消息 ID 跳转到对应的消息
 * @param id
 * @param msgId
 */
export function jumpToChat(userId: string, msgId: string) {
    const chatStore = useChatStore()
    const contactStore = useContactStore()
    if (chatStore.chatInfo.show.id != Number(userId)) {
        const body = document.getElementById('user-' + userId)
        if (body === null) {
            // 从缓存列表里寻找这个 ID
            for (let i = 0; i < contactStore.userList.length; i++) {
                const item = contactStore.userList[i]
                const id =
                    item.user_id !== undefined ? item.user_id : item.group_id
                if (String(id) === userId) {
                    // 把它插入到显示列表的第一个
                    contactStore.showList?.unshift(item)
                    nextTick(() => {
                        const bodyNext = document.getElementById(
                            'user-' + userId,
                        )
                        if (bodyNext !== null) {
                            // 添加一个消息跳转标记
                            bodyNext.dataset.jump = msgId
                            // 然后点一下它触发聊天框切换
                            bodyNext.click()
                        }
                    })
                    break
                }
            }
        } else {
            body.click()
        }
    } else {
        // 当前聊天已经打开，是没有焦点触发的消息通知；直接滚动到消息。
        scrollToMsg(msgId, true)
    }
}

/**
 * 下载文件
 * @param url 文件链接
 * @param name 文件名
 * @param onprocess 下载进度回调
 * @param oncancel 下载取消回调
 * @returns 清理函数，用于移除监听器
 */
export function downloadFile(
    url: string,
    name: string,
    onprocess: (event: ProgressEvent & { [key: string]: any }) => undefined,
    oncancel: (event: ProgressEvent & { [key: string]: any }) => undefined,
): () => void {
    if (document.location.protocol == 'https:') {
        // 判断下载文件 URL 的协议
        // PS：Chrome 不会对 http 下载的文件进行协议升级
        if (url.toLowerCase().startsWith('http:')) {
            url = 'https' + url.substring(url.indexOf('://'))
        }
    }
    if (backend.isWeb()) {
        try {
            new FileDownloader({
                url: url,
                autoStart: true,
                process: onprocess,
                nameCallback: function () {
                    return name
                },
            })
        } catch (e) {
            logger.error(e as Error, '下载文件失败')
        }
        return () => {} // Web 平台不需要清理
    } else {
        // 创建命名回调函数以便后续移除
        const processCallback = (event: any, data: any) => {
            onprocess(data || event.payload)
        }
        const cancelCallback = (event: any, data: any) => {
            oncancel(data || event.payload)
        }
        backend.addListener(undefined, 'sys:downloadBack', processCallback)
        backend.addListener(undefined, 'sys:downloadCancel', cancelCallback)
        backend.call(undefined, 'sys:download', false, {
            downloadPath: url,
            fileName: name,
        })
        // 返回清理函数
        return () => {
            backend.removeListener(undefined, 'sys:downloadBack', processCallback)
            backend.removeListener(undefined, 'sys:downloadCancel', cancelCallback)
        }
    }
}
