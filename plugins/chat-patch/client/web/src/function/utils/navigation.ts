import FileDownloader from 'js-file-downloader';
import { Logger, PopInfo } from '../../function/base';
import { localAnchor, mergeHistory } from '../history-page'
import { loadChatHistoryPage } from '../chat-history'
import { Connector, refreshAllBots } from '../../function/connect';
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
    uiStore.historyPaging = { initializing: true }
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
        if (isStale()) return
        uiStore.historyPaging.local = localMsgs.length === 20 ? localAnchor(localMsgs[0]) : null
        if (localMsgs.length > 0) {
            chatStore.messageList = localMsgs
        }
    }
    if (isStale()) return
    try {
        const page = await loadChatHistoryPage({
            platform: String(authStore.loginInfo.platform ?? ''),
            selfId: String(authStore.loginInfo.uin ?? ''),
            channelId,
            limit: HISTORY_INITIAL_LIMIT,
        })
        if (isStale()) return
        uiStore.historyPaging.cursor = page.cursor
        if (page.messages.length) {
            // 限制旧会话预览的数量，保留完整首屏，避免合并后裁掉游标边界。
            chatStore.messageList = mergeHistory(chatStore.messageList.slice(-HISTORY_INITIAL_LIMIT), page.messages)
        }
    } catch (error) {
        logger.error(error as Error, '[LocalHistory] 加载聊天记录缓存失败')
    } finally {
        if (!isStale()) uiStore.historyPaging.initializing = false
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
 * @param onEnd 下载结束后释放调用方的临时资源
 * @returns 清理函数，用于移除监听器
 */
export function downloadFile(
    url: string,
    name: string,
    onprocess: (event: ProgressEvent) => undefined,
    oncancel: (event: ProgressEvent) => undefined,
    onEnd?: () => void,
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
            void new FileDownloader({
                url,
                autoStart: true,
                process: onprocess,
                nameCallback: () => name,
            }).catch((error: unknown) => {
                logger.error(error as Error, '下载文件失败')
            }).finally(onEnd)
        } catch (e) {
            onEnd?.()
            logger.error(e as Error, '下载文件失败')
        }
        return () => {}
    }

    let active = true
    function cleanup() {
        if (!active) return
        active = false
        backend.removeListener(undefined, 'sys:downloadBack', processCallback)
        backend.removeListener(undefined, 'sys:downloadCancel', cancelCallback)
        onEnd?.()
    }
    // Electron 通过第二个参数传进度，Tauri 使用事件的 payload。
    function processCallback(event: { payload: ProgressEvent }, data?: ProgressEvent) {
        const progress = data ?? event.payload
        onprocess(progress)
        if (progress.total > 0 && progress.loaded >= progress.total) cleanup()
    }
    function cancelCallback(event: { payload: ProgressEvent }, data?: ProgressEvent) {
        oncancel(data ?? event.payload)
        cleanup()
    }
    backend.addListener(undefined, 'sys:downloadBack', processCallback)
    backend.addListener(undefined, 'sys:downloadCancel', cancelCallback)
    backend.call(undefined, 'sys:download', false, {
        downloadPath: url,
        fileName: name,
    })
    return cleanup
}
