import anime from 'animejs';
import option from '../../function/option';
import { PopInfo, PopType } from '../../function/base';
import { useSettingsStore } from '../../state/settings';
import { v4 as uuid } from 'uuid';
import { Connector } from '../../function/connect';
import { getBootstrap, getLogins } from '../../function/satori';
import { BotMsgType, UserFriendElem, UserGroupElem } from '../elements/information';
import { sendStatEvent } from './appUtil';
import { backend } from '../../runtime/backend';
import { useContactStore } from '../../state/contact';
import { useUIStore } from '../../state/ui';
import { useAuthStore } from '../../state/auth';
import { useChatStore } from '../../state/chat';
import { findSessionContact, getSessionAliases, getSessionDedupKey, getSessionId, mergeSessionState, normalizeSessionId, upsertSessionContact } from './sessionUtil';
import { logger, getMsgRawTxt, parsePreviewMarkup, getBase64Source, isBase64Source, toPreviewImageSrc, escapeMarkupAttr } from './message-format'

export { getMsgData, buildMsgList, parseMsgList, getMsgRawTxt, hasAtMe, parseJSONCQCode, parseCQ, getLocalMediaUrl } from './message-format'

async function uploadBase64Source(source: string, name = ''): Promise<string> {
    try {
        const info = await getBootstrap()
        const basePath = info.basePath || '/chat-patch'
        const normalized = source.startsWith('base64://') ? source.slice(9) : source
        const base64 = normalized.includes('base64,')
            ? normalized.slice(normalized.indexOf('base64,') + 7)
            : normalized
        const binary = atob(base64)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
        const mime = normalized.startsWith('data:')
            ? normalized.slice(5, normalized.indexOf(';')).toLowerCase()
            : 'application/octet-stream'
        const query = name ? `?name=${encodeURIComponent(name)}` : ''
        const response = await fetch(`${location.origin}${basePath}/api/upload-media${query}`, {
            method: 'POST',
            headers: { 'Content-Type': mime || 'application/octet-stream' },
            body: bytes,
        })
        if (!response.ok) return ''
        const result = await response.json() as Record<string, unknown>
        return typeof result.path === 'string' ? result.path : ''
    } catch {
        return ''
    }
}

async function persistBase64Markup(markup: string): Promise<string> {
    const pattern = /<(img|audio|video|file)\b([^>]*)>/gi
    let output = ''
    let last = 0
    let match: RegExpExecArray | null
    while ((match = pattern.exec(markup)) !== null) {
        const tag = match[1]
        let attrs = match[2]
        const selfClosing = /\/\s*$/.test(attrs)
        if (selfClosing) attrs = attrs.replace(/\/\s*$/, '')
        const srcMatch = /\bsrc\s*=\s*(["'])(.*?)\1/i.exec(attrs)
        const nameMatch = /\bname\s*=\s*(["'])(.*?)\1/i.exec(attrs)
        if (srcMatch && isBase64Source(srcMatch[2])) {
            const localUrl = await uploadBase64Source(srcMatch[2], nameMatch?.[2] ?? '')
            if (!localUrl) throw new Error('媒体上传失败，未发送原始 Base64')
            attrs = attrs.replace(srcMatch[0], `src="${escapeMarkupAttr(localUrl)}"`)
        }
        output += markup.slice(last, match.index)
        output += `<${tag}${attrs}${selfClosing ? '/>' : '>'}`
        last = match.index + match[0].length
    }
    return output + markup.slice(last)
}

async function persistBase64Media(msg: string | any[] | undefined): Promise<string | any[] | undefined> {
    if (typeof msg === 'string') return persistBase64Markup(msg)
    if (!Array.isArray(msg)) return msg
    return Promise.all(msg.map(async (item) => {
        const source = getBase64Source(item)
        if (!source) return item
        const localUrl = await uploadBase64Source(source, item?.fileName ?? item?.name ?? '')
        if (!localUrl) throw new Error('媒体上传失败，未发送原始 Base64')
        return {
            ...item,
            file: localUrl,
            url: localUrl,
            localPath: localUrl,
        }
    }))
}

export async function sendMsgRaw(
    id: string,
    type: string,
    msg: string | any[] | undefined,
    preShow = false,
    echo = 'sendMsgBack',
    targetChannelId?: string,
    targetGuildId?: string,
) {
    const chatStore = useChatStore()
    const authStore = useAuthStore()
    const contactStore = useContactStore()
    const uiStore = useUIStore()
    if (id === undefined || id === null || String(id) === '' || String(id) === '0') return
    // 如果消息为空则不发送
    if (msg == undefined || msg == '' || (Array.isArray(msg) && msg.length == 0)) {
        return
    }
    // 预发送消息
    // 将消息构建为完整消息体先显示出去
    const msgUUID = uuid()
    if (preShow) {
        const botLogin = getLogins().find((item) => {
            return item.platform === String(authStore.loginInfo.platform ?? '') &&
                item.selfId === String(authStore.loginInfo.uin ?? '')
        })
        const preShowMsg = typeof msg === 'string'
            ? parsePreviewMarkup(msg)
            : JSON.parse(JSON.stringify(msg));
        preShowMsg.forEach((item: any) => {
            // 对 base64 图片做特殊处理
            if (item.type == 'image') {
                item.url = toPreviewImageSrc(item)
            }
            if (item.type == 'record' && String(item?.file ?? '').startsWith('base64://')) {
                const b64Str = (item.file as string).substring(9)
                item.url = 'data:audio/webm;base64,' + b64Str
            }
        })
        const showMsg = {
            revoke: true,
            fake_msg: true,
            message_id: msgUUID,
            fake_message_id: msgUUID,       // 用来作为这条消息的唯一标识，防止 message_id 刷新导致的闪烁
            message_type: chatStore.chatInfo.show.type,
            time: parseInt(String(new Date().getTime() / 1000)),
            local_time: Date.now(),
            timestamp_ms: Date.now(),
            time_ms: Date.now(),
            post_type: 'message',
            sender: {
                user_id: authStore.loginInfo.uin,
                nickname: authStore.loginInfo.nickname,
                avatar: authStore.loginInfo.avatar || botLogin?.avatar,
            },
            message: preShowMsg,
        } as { [key: string]: any }
        showMsg.raw_message = getMsgRawTxt(showMsg)

        const isGroupChat = chatStore.chatInfo.show.type === 'group'
        showMsg.channel_type = isGroupChat ? 0 : 1
        if (isGroupChat) {
            showMsg.group_id = chatStore.chatInfo.show.id
        } else {
            showMsg.user_id = chatStore.chatInfo.show.id
        }
        chatStore.messageList = chatStore.messageList.concat([showMsg])

        // 发送方不一定会上报自身消息事件，先用预发送消息同步会话预览。
        const sessionId = normalizeSessionId(
            targetChannelId
            || chatStore.chatInfo.show.channel_id
            || String(id).split('/')[0],
        )
        const session = contactStore.baseOnMsgList.get(sessionId) ??
            findSessionContact(contactStore.userList, sessionId)
        if (session) {
            const raw = getMsgRawTxt(showMsg)
            const senderName = authStore.loginInfo.nickname
            Object.assign(session, {
                message_id: showMsg.message_id,
                raw_msg: type === 'group' && senderName ? `${senderName}: ${raw}` : raw,
                raw_msg_base: raw,
                time: showMsg.time * 1000,
            })
            if (type === 'group') {
                // 群发送预览同步到联系人列表，同时进入群会话列表
                contactStore.userList = upsertSessionContact(contactStore.userList, session)
            } else if (session._groupMember) {
                session._groupMember = false
            }
            contactStore.baseOnMsgList.set(normalizeSessionId(sessionId), session)
            updateBaseOnMsgList()
        }
    }
    // 预发送保留 Base64 用于本地预览；真正发送前先写入后端临时目录
    try {
        msg = await persistBase64Media(msg)
    } catch (error) {
        logger.error(error as Error, '媒体上传失败，已阻止发送原始 Base64')
        return
    }
    const fakeMessage = chatStore.messageList.find((item) => {
        return String(item.fake_message_id ?? '') === msgUUID
    })
    if (fakeMessage) {
        if (typeof msg === 'string') {
            fakeMessage.message = parsePreviewMarkup(msg)
        } else if (Array.isArray(msg)) {
            fakeMessage.message = msg
        }
        fakeMessage.raw_message = getMsgRawTxt(fakeMessage)
    }
    // 检查消息体是否需要处理
    if (uiStore.msgType == BotMsgType.Array) {
        if (msg && typeof msg != 'string') {
            const newMsg: Array<{ type: string, data: Record<string, unknown> }> = []
            msg.forEach((item) => {
                const newResult = { type: item.type, data: { ...item } }
                delete newResult.data.type
                // 特殊处理，如果 newResult.data 里有 _type 字段，给它改成 type
                if (newResult.data._type != undefined) {
                    newResult.data.type = newResult.data._type
                    delete newResult.data._type
                }
                newMsg.push(newResult)
            })
            msg = newMsg
        }
    }
    if (msg !== undefined && msg.length > 0) {
        if (authStore.jsonMap.name === 'Lagrange.OneBot') {
            lgrSendMsg(id, msg, type, echo + '_uuid_' + msgUUID)
            sendStatEvent('send_msg', { type: type })
            return
        }
        switch (type) {
            case 'group':
                Connector.send(
                    authStore.jsonMap.message_list.name_group_send ??
                    'send_msg',
                    {
                        group_id: id,
                        guild_id: String(targetGuildId ?? chatStore.chatInfo.show.guild_id ?? id),
                        channel_id: String(targetChannelId ?? chatStore.chatInfo.show.channel_id ?? id),
                        message: msg,
                    },
                    echo + '_uuid_' + msgUUID,
                )
                break
            case 'user': {
                if (String(id).indexOf('/') > 1) {
                    Connector.send(
                        authStore.jsonMap.message_list.name_temp_send ??
                        'send_temp_msg',
                        {
                            user_id: id.split('/')[0],
                            group_id: id.split('/')[1],
                            channel_id: String(targetChannelId ?? chatStore.chatInfo.show.channel_id ?? String(id).split('/')[0]),
                            message: msg,
                        },
                        echo + '_uuid_' + msgUUID,
                    )
                } else {
                    Connector.send(
                        authStore.jsonMap.message_list.name_user_send ??
                        'send_msg',
                        {
                            user_id: id,
                            channel_id: String(targetChannelId ?? chatStore.chatInfo.show.channel_id ?? String(id)),
                            message: msg,
                        },
                        echo + '_uuid_' + msgUUID,
                    )
                }
                break
            }
        }
        sendStatEvent('send_msg', { type: type })
    }
}

export function updateLastestHistory(item: UserFriendElem & UserGroupElem) {
    const authStore = useAuthStore()
    // 发起获取历史消息请求
    const type = item.user_id ? 'user' : 'group'
    const id = item.user_id ? item.user_id : item.group_id
    const sessionId = normalizeSessionId(getSessionId(item))
    let name
    if (authStore.jsonMap.message_list && type != 'group') {
        name = authStore.jsonMap.message_list.private_name
    } else {
        name = authStore.jsonMap.message_list.name
    }
    Connector.send(
        name ?? 'get_chat_history',
        {
            message_type: authStore.jsonMap.message_list.message_type[type],
            group_id: id,
            user_id: id,
            message_seq: 0,
            message_id: 0,
            count: 1,
        },
        'getChatHistoryOnMsg_' + sessionId,
    )
}

function getSessionTime(item: UserFriendElem & UserGroupElem) {
    const time = Number(item.time ?? 0)
    return Number.isFinite(time) ? time : 0
}

function getSessionSortName(item: UserFriendElem & UserGroupElem) {
    return item.py_start ?? getShowName(item.group_name ?? item.nickname ?? '', item.remark ?? '')
}

function normalizeBaseSessionMap() {
    const contactStore = useContactStore()
    let needNormalize = false
    const seen = new Map<string, UserFriendElem & UserGroupElem>()
    for (const [rawKey, item] of contactStore.baseOnMsgList) {
        const id = getSessionDedupKey(item)
        if (id === '0' || id === '') continue
        const existing = seen.get(id)
        if (existing && existing !== item) {
            needNormalize = true
            continue
        }
        seen.set(id, item)
        if (
            typeof rawKey !== 'string' ||
            !getSessionAliases(item).includes(normalizeSessionId(rawKey))
        ) {
            needNormalize = true
        }
    }
    if (!needNormalize) return

    const canonical = new Map<string, UserFriendElem & UserGroupElem>()
    contactStore.baseOnMsgList.forEach((item) => {
        const id = getSessionDedupKey(item)
        if (id === '0' || id === '') return
        const existing = canonical.get(id)
        if (existing && existing !== item) {
            canonical.set(id, mergeSessionState(existing, item))
        } else if (!existing) {
            canonical.set(id, item)
        }
    })
    contactStore.baseOnMsgList.clear()
    for (const [id, item] of canonical) {
        for (const alias of getSessionAliases(item)) {
            contactStore.baseOnMsgList.set(alias, item)
        }
    }
}

function getSessionList() {
    const contactStore = useContactStore()
    const settingsStore = useSettingsStore()
    const sessionMap = new Map<string, UserFriendElem & UserGroupElem>()

    const addSession = (item: UserFriendElem & UserGroupElem) => {
        const id = getSessionDedupKey(item)
        if (id === '0' || id === '') return
        const existing = sessionMap.get(id)
        if (existing && existing !== item) {
            sessionMap.set(id, mergeSessionState(existing, item))
        } else if (!existing) {
            sessionMap.set(id, item)
        }
    }

    if (settingsStore.sysConfig.session_display_mode === 'all') {
        contactStore.userList.forEach((item) => {
            if (!item._groupMember) addSession(item)
        })
    }

    contactStore.baseOnMsgList.forEach((item) => {
        addSession(item)
    })

    return [...sessionMap.values()]
}

/**
 * 刷新消息列表排序
 */
export function updateBaseOnMsgList() {
    const contactStore = useContactStore()
    const settingsStore = useSettingsStore()
    normalizeBaseSessionMap()
    const allList = getSessionList()
    // 先更具 item.always_top 是不是 true 拆为两个数组
    const topList = allList.filter((item) => item.always_top)
    const normalList = allList.filter((item) => !item.always_top)
    // 将两个数组按照 item.time 降序排序
    // item.time 不存在或者相同时按照 item.py_start 降序排序

    const sortFun = (
        a: UserFriendElem & UserGroupElem,
        b: UserFriendElem & UserGroupElem,
    ) => {
        const timeA = getSessionTime(a)
        const timeB = getSessionTime(b)
        if (timeA !== timeB) return timeB - timeA

        return getSessionSortName(b).localeCompare(getSessionSortName(a))
    }
    topList.sort(sortFun)
    normalList.sort(sortFun)

    let onMsgList: typeof allList = []
    let groupAssistList: typeof allList = []
    if (settingsStore.sysConfig.bubble_sort_user) {
        // 将 normalList 进行拆分
        const shouldShowInMainList = (item: UserFriendElem & UserGroupElem) => {
            return item.group_id
                ? item.always_top
                : Boolean(item.user_id) || item.always_top
        }
        onMsgList = topList.concat(normalList.filter((item) => {
            return shouldShowInMainList(item)
        }))
        groupAssistList = normalList.filter((item) => {
            return item.group_id && !shouldShowInMainList(item)
        })
    } else {
        onMsgList = topList.concat(normalList)
    }

    contactStore.onMsgList = onMsgList
    contactStore.groupAssistList = groupAssistList
}

/**
 * 判断当前消息是否可以通知
 * @param id 群号
 * @returns 是否可以通知
 */
export function canGroupNotice(id: number | string) {
    const authStore = useAuthStore()
    const noticeInfo = option.get('notice_group') ?? {}
    const list = noticeInfo[authStore.loginInfo.uin]
    if (list) {
        return list.indexOf(id) >= 0
    }
    return false
}

/**
 * 戳一戳触发动画
 * @param animeBody 动画作用的元素
 * @param windowInfo 窗口信息，在 electron 中使用
 */
export function pokeAnime(animeBody: HTMLElement | null, windowInfo = null as {
    x: number
    y: number
    width: number
    height: number
} | null) {
    if (animeBody) {
        const timeLine = anime.timeline({ targets: animeBody })
        // 如果窗口小于 500px 播放完整的动画（手机端样式）
        if (
            (document.getElementById('app')?.offsetWidth ?? 500) <
            500
        ) {
            navigator.vibrate([10, 740, 10])
            timeLine.add({ translateX: 30, duration: 600, easing: 'cubicBezier(.44,.09,.53,1)' })
                .add({ translateX: 0, duration: 150, easing: 'cubicBezier(.44,.09,.53,1)' })
                .add({ translateX: [0, 25, 0], duration: 500, easing: 'cubicBezier(.21,.27,.82,.67)' })
                .add({ targets: {}, duration: 1000 })
                .add({ translateX: 70, duration: 1300, easing: 'cubicBezier(.89,.72,.72,1.13)' })
                .add({ translateX: 0, duration: 100, easing: 'easeOutSine' })
        }
        timeLine.add({ translateX: [-10, 10, -5, 5, 0], duration: 500, easing: 'cubicBezier(.44,.09,.53,1)' })
        timeLine.change = async () => {
            if (animeBody) {
                animeBody.parentElement?.parentElement?.classList.add('poking')
                const teansformX = animeBody.style.transform
                // teansformX 的数字可能是科学计数法，需要转换为普通数字
                let num = Number((teansformX.match(/-?\d+\.?\d*/g) ?? [0])[0])
                // 取整
                num = Math.round(num)
                // 输出 translateX
                if (backend.isDesktop() && windowInfo) {
                    await backend.call(undefined, 'win:move', false, {
                        x: windowInfo.x + num,
                        y: windowInfo.y,
                    })
                }
            }
        }
        timeLine.changeComplete = () => {
            if (animeBody) {
                animeBody.parentElement?.parentElement?.classList.remove('poking')
            }
        }
    }
}

export function sendMsgAppendInfo(msg: any) {
    if (msg.message) {
        msg.message.forEach(() => {
            // TODO: 消息附加功能，暂时没用到
        })
    }
}

/**
 *
 * @param base group_name 或者 nickname
 * @param remark remark
 * @returns 显示的名称
 */
export function getShowName(base: string, remark: string) {
    if (!remark || remark == '' || remark == base) {
        return base.replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
    } else {
        return (remark + '（' + base + '）').replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
    }
}

/**
 * 判断是否需要显示时间戳（上下超过五分钟的消息）
 * @param timePrv 上条消息的时间戳（10 位）
 * @param timeNow 当前消息的时间戳（10 位）
 */
export function isShowTime(
    timePrv: number | undefined,
    timeNow: number,
    alwaysShow = false,
): boolean {
    if (alwaysShow) return true
    if (timePrv == undefined) return false
    // 五分钟 10 位时间戳相差 300
    return timeNow - timePrv >= 300
}

/**
 * 计算 QQ 等级图标
 * @param level QQ 等级
 * @returns 图标数量
 */
export function qqLevelIcons(level: number) {
    const result = {
        crown: 0,  // 皇冠
        sun: 0,    // 太阳
        moon: 0,   // 月亮
        star: 0    // 星星
    };

    result.crown = Math.floor(level / 64);
    level %= 64;

    result.sun = Math.floor(level / 16);
    level %= 16;

    result.moon = Math.floor(level / 4);
    level %= 4;

    result.star = level;

    return result;
}

/**
 * 计算 QQ 等级表情
 * @param level QQ 等级
 * @returns 表情字符串
 */
export function qqLevelToEmoji(level: number) {
    const rawLevel = level
    if (level <= 0) return level

    const { crown, sun, moon, star } = qqLevelIcons(level)

    return '👑'.repeat(crown) + '☀️'.repeat(sun) + '🌙'.repeat(moon) + '⭐️'.repeat(star) + '（' + rawLevel + '）';
}

/**
 * 将图片 URL 转换为 PNG 格式的 Uint8Array
 * 支持 base64 和 HTTP URL 格式的图片
 * @param imageUrl 图片 URL
 */
export async function getImageUrlData(imageUrl: string): Promise<{ buffer: Uint8Array, blob: Blob }> {
    return new Promise((resolve, reject) => {
        const img = new Image()

        img.onload = () => {
            try {
                // 创建 canvas 并设置尺寸
                const canvas = document.createElement('canvas')
                canvas.width = img.width
                canvas.height = img.height

                // 获取 2D 上下文并绘制图片
                const ctx = canvas.getContext('2d')
                if (!ctx) {
                    reject(new Error('无法获取 Canvas 上下文'))
                    return
                }

                ctx.drawImage(img, 0, 0)

                // 将 canvas 转换为 PNG 格式的 blob
                canvas.toBlob((blob) => {
                    if (!blob) {
                        reject(new Error('图片转换失败'))
                        return
                    }

                    // 读取 blob 为 ArrayBuffer，然后转换为 Uint8Array
                    const reader = new FileReader()
                    reader.onload = () => {
                        const arrayBuffer = reader.result as ArrayBuffer
                        resolve({
                            buffer: new Uint8Array(arrayBuffer),
                            blob: blob
                        }
                        )
                    }
                    reader.onerror = () => {
                        reject(new Error('读取图片数据失败'))
                    }
                    reader.readAsArrayBuffer(blob)
                }, 'image/png') // 强制转换为 PNG 格式
            } catch (error) {
                reject(error)
            }
        }

        img.onerror = () => {
            reject(new Error('图片加载失败'))
        }

        // 处理跨域问题
        img.crossOrigin = 'anonymous'
        img.src = imageUrl
    })
}

/**
 * 判断这个消息是不是[已删除]
 * @param msg
 */
export function isDeleteMsg(msg: any): boolean {
    const authStore = useAuthStore()
    if (!['message', 'message_sent'].includes(msg.post_type)) return false
    if (msg.sender.user_id !== authStore.loginInfo.uin) return false
    if (msg.raw_message !== '&#91;已删除&#93;') return false
    return true
}

/**
 * 获取两个字符串之间的差异
 * @param a 原字符串
 * @param b 新字符串
 * @returns 差异列表，包含差异的起始位置、结束位置和差异内容
 */
export function getDifferencesWithRanges(a: string, b: string) {
    let i = 0; // a 的指针
    let j = 0; // b 的指针
    const diffs = [] as { start: number; end: number; str: string }[]
    let currentDiffStart = null as number | null
    let currentDiffStr = ''

    while (j < b.length) {
        if (i < a.length && a[i] === b[j]) {
            // 遇到匹配字符，先保存上一个差异块
            if (currentDiffStr) {
                diffs.push({
                    start: currentDiffStart!,
                    end: j - 1,
                    str: currentDiffStr
                })
                currentDiffStr = ''
                currentDiffStart = null
            }
            i++;
        } else {
            // 遇到差异字符，记录
            if (currentDiffStart === null) currentDiffStart = j;
            currentDiffStr += b[j];
        }
        j++;
    }

    // 遍历结束，如果还有未保存的差异块
    if (currentDiffStr) {
        diffs.push({
            start: currentDiffStart!,
            end: j - 1,
            str: currentDiffStr
        });
    }

    return diffs;
}

interface LgrNode {
    type: 'node'
    data: {
        user_id: number | string
        nickname?: string
        content: Array<{ type: string } & Record<string, unknown>>
    }
}

function isLgrNode(item: unknown): item is LgrNode {
    if (!item || typeof item !== 'object' || !('type' in item) || item.type !== 'node' || !('data' in item)) return false
    const { data } = item
    return !!data && typeof data === 'object'
        && 'user_id' in data && (typeof data.user_id === 'number' || typeof data.user_id === 'string')
        && (!('nickname' in data) || typeof data.nickname === 'string')
        && 'content' in data && Array.isArray(data.content)
        && data.content.every((part: unknown) => !!part && typeof part === 'object' && 'type' in part && typeof part.type === 'string')
}

// Lagrange 的转发节点需要将嵌套消息段重新封装为 OneBot 格式。
function lgrSendMsg(id: string, msg: string | unknown[], type: string, cb: string) {
    if (Array.isArray(msg) && msg.length && msg.every(isLgrNode)) {
        const sendMsgs = msg.map(({ type, data }) => ({
            type,
            data: {
                user_id: String(data.user_id),
                nickname: data.nickname,
                content: data.content.map(({ type, ...data }) => ({ type, data })),
            },
        }))
        if (type === 'group') {
            Connector.send(
                'send_group_forward_msg',
                { group_id: id, messages: sendMsgs },
                cb,
            )
        } else if (type === 'user') {
            Connector.send(
                'send_private_forward_msg',
                { user_id: id, messages: sendMsgs },
                cb,
            )
        } else {
            new PopInfo().add(PopType.ERR, 'lgr不支持匿名聊天')
        }
    } else {
        if (type === 'group') {
            Connector.send(
                'send_group_msg',
                { group_id: id, message: msg },
                cb,
            )
        } else if (type === 'user') {
            Connector.send(
                'send_private_msg',
                { user_id: id, message: msg },
                cb,
            )
        } else {
            new PopInfo().add(PopType.ERR, 'lgr不支持匿名聊天')
        }
    }
}
