import option from '../../function/option';
import { useAuthStore } from '../../state/auth';

export { vMenu, vAutoFocus, type SearchBinding, createVSearch, vSearch, vHide, vEsc, type VMoveOptions, vMove, vLongHover, vTooltip } from './directives'
export { updateWinColor, loadWinColor, createMenu, updateMenu, createIpc, loadMobile, loadAppendStyle, checkUpdate, showReleaseHistory, checkOpenTimes, checkNotice, BackendRequest, loadJsonMap } from './startup'
export { shouldAutoFocus, isRobot, useStayEvent, useEventListener, useViewportUnits, useKeyboard, useLocalStorage } from './interaction'
export { scrollToMsg, openLink, loadHistory, reloadUsers, reloadCookies, jumpToChat, downloadFile } from './navigation'

/**
* UM：上报事件
* @param event 事件名
* @param data 数据
* @param saveLocal 是否额外保存到前端 localStorage
*/
export interface LocalStatEventRecord {
    event: string
    data: { [key: string]: any }
    time: number
}

export const LOCAL_STAT_EVENT_STORAGE_KEY = 'local_umami_stat_events'
const LOCAL_STAT_EVENT_MAX_COUNT = 500

function getBrowserLocalStatEvents(): LocalStatEventRecord[] {
    try {
        const storage = globalThis.localStorage
        const raw = storage.getItem(LOCAL_STAT_EVENT_STORAGE_KEY)
        if (!raw) return []
        const parsed = JSON.parse(raw)
        return Array.isArray(parsed) ? parsed : []
    } catch {
        return []
    }
}

function saveBrowserLocalStatEvent(record: LocalStatEventRecord): void {
    try {
        const storage = globalThis.localStorage
        const list = getBrowserLocalStatEvents()
        list.push(record)
        if (list.length > LOCAL_STAT_EVENT_MAX_COUNT) {
            list.splice(0, list.length - LOCAL_STAT_EVENT_MAX_COUNT)
        }
        storage.setItem(LOCAL_STAT_EVENT_STORAGE_KEY, JSON.stringify(list))
    } catch {
        // ignore local cache failures
    }
}

export function sendStatEvent(event: string, data: { [key: string]: any }, saveLocal = false) {
    if (saveLocal) {
        saveBrowserLocalStatEvent({
            event,
            data,
            time: Date.now(),
        })
    }

    // Satori 版本不启用 Stapxs 统计服务
}

/**
 * UM：上报会话数据
 * @param data 数据
 */
export function sendIdentifyData(data: { [key: string]: any }) {
    // Satori 版本不启用 Stapxs 统计服务
}

/**
* 切换群组通知状态
* @param group_id 群组 ID
* @param open 是否开启通知
*/
export function changeGroupNotice(group_id: number, open: boolean) {
    const authStore = useAuthStore()
    const noticeInfo = option.get('notice_group') ?? {}
    const list = noticeInfo[authStore.loginInfo.uin]
    if (open) {
        if (list) {
            list.push(group_id)
        } else {
            noticeInfo[authStore.loginInfo.uin] = [group_id]
        }
        option.save('notice_group', noticeInfo)
    } else {
        if (list) {
            const index = list.indexOf(group_id)
            if (index >= 0) {
                list.splice(index, 1)
            }
        }
        option.save('notice_group', noticeInfo)
    }
}
