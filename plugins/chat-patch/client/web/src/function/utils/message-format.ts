import jp from 'jsonpath';
import app from '../../main';
import { Logger } from '../../function/base';
import { BotMsgType, MsgItemElem } from '../elements/information';
import { useUIStore } from '../../state/ui';
import { useAuthStore } from '../../state/auth';
import { useChatStore } from '../../state/chat';

export const logger = new Logger()

/**
 * 根据 JSON Path 映射数据返回需要的内容体
 * @param msg
 * @param map
 * @returns
 */
export function getMsgData(
    name: string,
    msg: { [key: string]: any },
    map: string | { [key: string]: any },
) {
    let back: ReturnType<typeof jp.query> | undefined
    // 解析数据
    if (map != undefined) {
        if (typeof map == 'string' || map.source != undefined) {
            try {
                if (msg == null || typeof msg != 'object' || Array.isArray(msg)) {
                    return back
                }
                back = jp.query(
                    msg,
                    replaceJPValue(typeof map == 'string' ? map : map.source),
                )
                if (back && typeof map != 'string' && map.list != undefined) {
                    const backList: Record<string, unknown>[] = []
                    back.forEach((item) => {
                        if (item == null || typeof item != 'object') return
                        const itemObj: Record<string, unknown> = {}
                        Object.keys(map.list).forEach((key: string) => {
                            if (typeof map.list[key] == 'string' && map.list[key] != '') {
                                if (map.list[key].startsWith('/'))
                                    itemObj[key] =
                                        item[map.list[key].substring(1)]
                                else {
                                    let nameKey = map.list[key]
                                    let regexKey = null
                                    if (nameKey.indexOf('@') > -1) {
                                        const [name, key] = nameKey.split('@')
                                        nameKey = name
                                        regexKey = key
                                    }
                                    itemObj[key] = jp.query(
                                        item,
                                        replaceJPValue(nameKey),
                                    )
                                    if (regexKey != null) {
                                        const regex = new RegExp(regexKey)
                                        const match = String(itemObj[key] ?? '').match(regex)
                                        if (match != null) {
                                            itemObj[key] = match[0]
                                        }
                                    }
                                }
                            }
                        })
                        backList.push(itemObj)
                    })
                    back = backList
                }
            } catch (ex) {
                logger.error(
                    ex as Error,
                    `解析消息 JSON 错误：${name} -> ${map}`,
                )
            }
        } else {
            const data = {} as { [key: string]: any }
            Object.keys(map).forEach((key) => {
                if (
                    map[key] != undefined &&
                    map[key] !== '' &&
                    !key.startsWith('_')
                ) {
                    if (msg == null || typeof msg != 'object' || Array.isArray(msg)) {
                        return
                    }
                    try {
                        data[key] = jp.query(msg, replaceJPValue(map[key]))[0]
                    } catch (ex) {
                        logger.error(
                            ex as Error,
                            `解析 JSON 错误：${name} -> ${map}`,
                        )
                    }
                }
            })
            back = [data]
        }
    }
    return back
}
function replaceJPValue(jpStr: string) {
    const authStore = useAuthStore()
    return jpStr.replaceAll('<uin>', authStore.loginInfo.uin)
}

/**
 * 将一个消息体列表组装为基础消息列表便于解析（message 消息体可能不正确）
 * @param msgList
 * @param map
 * @returns
 */
export function buildMsgList(msgList: { [key: string]: any }): {
    [key: string]: any
} {
    const authStore = useAuthStore()
    const path = jp.parse(authStore.jsonMap.message_list.source)
    const keys = [] as string[]
    path.forEach((item) => {
        if (item.expression.value != '*' && item.expression.value != '$') {
            keys.push(item.expression.value)
        }
    })
    const result: Record<string, unknown> = {}
    let acc: Record<string, unknown> = result
    keys.forEach((key, index) => {
        if (index === keys.length - 1) {
            acc[key] = msgList
        } else {
            acc[key] = {}
        }
        acc = acc[key] as Record<string, unknown>
    })
    return result
}

export function parseMsgList(
    list: any,
    map: string,
    valueMap: { [key: string]: any },
): any[] {
    const uiStore = useUIStore()
    const authStore = useAuthStore()
    if (!Array.isArray(list) || list.length === 0 || !list[0]) {
        return []
    }
    // 判断消息类型
    if (typeof list[0].message == 'string') {
        uiStore.msgType = BotMsgType.CQCode
    } else {
        uiStore.msgType = BotMsgType.Array
    }
    // 消息类型的特殊处理
    switch (uiStore.msgType) {
        case BotMsgType.CQCode: {
            // 这儿会默认处理成 oicq2 的格式，所以 CQCode 消息请使用 oicq2 配置文件修改
            for (let i = 0; i < list.length; i++) {
                list[i] = parseCQ(list[i])
            }
            break
        }
        case BotMsgType.Array: {
            // 非扁平化消息体，这儿会取 _type 后半段的 JSON Path 将结果并入 message
            for (let i = 0; i < list.length; i++) {
                let msgList = list[i].message
                if (msgList == undefined) {
                    msgList = list[i].content
                }
                if (!Array.isArray(msgList)) {
                    continue
                }
                for (let j = 0; j < msgList.length; j++) {
                    const data = getMsgData(
                        'message_list_message',
                        msgList[j],
                        map,
                    )
                    // 如果 data 里有 type 字段，改成 type_item
                    if (data[0] && data[0]['type'] != undefined) {
                        data[0]['type_item'] = data[0]['type']
                        delete data[0]['type']
                    }
                    if (data != undefined && data.length == 1) {
                        msgList[j] = Object.assign(msgList[j], data[0])
                    }
                }
            }
        }
    }
    // 消息字段的标准化特殊处理
    if (valueMap != undefined) {
        for (let i = 0; i < list.length; i++) {
            Object.entries(valueMap).forEach(([type, values]) => {
                Object.entries(values).forEach(([key, value]) => {
                    let content = list[i].message
                    if (content == undefined) {
                        content = list[i].content
                    }
                    if (!Array.isArray(content)) {
                        return
                    }
                    content.forEach((item: any) => {
                        if (item.type == type) {
                            item[key] = jp.query(item, value as string)[0]
                        }
                        // 顺便把没用的 data 删了，这边要注意 item.data 必须是个对象
                        // 因为有些消息类型的 data 就叫 data
                        if (typeof item.data == 'object') {
                            delete item.data
                        }
                    })
                    // 其他处理
                    if (list[i].content != undefined) {
                        // 把 content 改成 message
                        list[i].message = content
                        delete list[i].content
                        // 添加一个 sender.user_id 为 user_id
                        list[i].sender = {
                            user_id: list[i].user_id,
                            nickname: list[i].nickname,
                        }
                    }
                })
            })
            // 补充 infoList
            const infoList = getMsgData('message_info', list[i], authStore.jsonMap.message_info)
            if (infoList != undefined) {
                list[i].infoList = infoList[0]
            }
        }
    }
    return list
}

/**
 * 将消息对象处理为扁平字符串
 * @param message 待处理的消息对象
 * @returns 字符串
 */
export function getMsgRawTxt(data: any): string {
    const { $t } = app.config.globalProperties
    const chatStore = useChatStore()
    const authStore = useAuthStore()

    const message = data.message as [{ [key: string]: any }]
    if (!Array.isArray(message)) {
        return data.raw_message ?? ''
    }
    const fromId = data.group_id ?? data.user_id
    let back = ''
    for (let i = 0; i < message.length; i++) {
        try {
            switch (message[i].type) {
                case 'at':
                    if (message[i].text == undefined) {
                        // 群内才可以 at，如果 at 消息中没有 text 字段
                        // 尝试去群成员列表中找到对应的昵称，群成员列表只在当前打开的群才有
                        if (
                            chatStore.chatInfo.show.id == fromId &&
                            chatStore.chatInfo.info.group_members
                        ) {
                            const user =
                                chatStore.chatInfo.info.group_members.find(
                                    (item) => item.user_id == message[i].qq,
                                )
                            if (user) {
                                back +=
                                    '@' +
                                    (user.card && user.card != '' ? user.card : user.nickname)
                                break
                            }
                        }
                        break
                    }
                    const atText = String(message[i].text)
                    back += atText.startsWith('@') ? atText : '@' + atText
                    break
                case 'text':
                    back += message[i].text
                        .replaceAll('\n', ' ')
                        .replaceAll('\r', ' ')
                    break
                case 'i18n':
                    back += message[i].path || '[i18n]'
                    break
                case 'forward':
                    back += '[' + $t('聊天记录') + ']'
                    break
                case 'face':
                    back += '[' + $t('表情') + ']'
                    break
                case 'bface':
                    back += message[i].text
                    break
                case 'image':
                    back += '[' + $t('图片') + ']'
                    break
                case 'record':
                    back += '[' + $t('语音') + ']'
                    break
                case 'video':
                    back += '[' + $t('视频') + ']'
                    break
                case 'file':
                    back += '[' + $t('文件') + ']'
                    break
                case 'json': {
                    try {
                        back += JSON.parse(message[i].data).prompt
                    } catch (error) {
                        back += '[' + $t('卡片消息') + ']'
                    }
                    break
                }
                case 'xml': {
                    let name = message[i].data.substring(
                        message[i].data.indexOf('<source name="') + 14,
                    )
                    name = name.substring(0, name.indexOf('"'))
                    back += '[' + name + ']'
                    break
                }
            }
        } catch (error) {
            logger.error(
                error as Error,
                '解析消息短格式错误：' + JSON.stringify(message[i]),
            )
        }
    }
    return back
}

export function hasAtMe(data: any): boolean {
    const message = data?.message
    if (!Array.isArray(message)) return false
    const authStore = useAuthStore()
    const selfId = String(authStore.loginInfo.uin ?? '')
    if (!selfId) return false
    return message.some((item) => item?.type === 'at' && String(item.qq) === selfId)
}

/**
 * 将消息对象转换为 CQCode
 * @param data
 * @returns CQCode 字符串
 */
export function parseJSONCQCode(data: any) {
    let back = ''
    data.forEach((item: any) => {
        if (item.type != 'text') {
            let body = '[CQ:' + item.type + ','
            Object.keys(item).forEach((key: any) => {
                body += `${key}=${item[key]},`
            })
            body = body.substring(0, body.length - 1) + ']'
            back += body
        } else {
            back += item.text
        }
    })
    return back
}

/**
 * 将扁平的 CQCode 消息处理成消息对象
 * @param msg CQCode 消息
 * @returns 消息对象
 */
export function parseCQ(data: any) {
    let msg = data.message as string
    // 将纯文本也处理为 CQCode 格式
    // PS：这儿不用担心方括号本身，go-cqhttp 会把它转义掉
    let reg = /^[^\]]+?\[|\].+\[|\][^[]+$|^[^[\]]+$/g
    const textList = msg.match(reg)
    if (textList !== null) {
        textList.forEach((item) => {
            item = item.replace(']', '').replace('[', '')
            msg = msg.replace(item, `[CQ:text,text=${item}]`)
        })
    }
    // 拆分 CQCode
    reg = /\[.+?\]/g
    msg = msg.replaceAll('\n', '\\n')
    const list = msg.match(reg)
    // 处理为 object
    const back: { [ket: string]: any }[] = []
    reg = /\[CQ:([^,]+),(.*)\]/g
    if (list !== null) {
        list.forEach((item) => {
            if (item.match(reg) !== null) {
                const info: { [key: string]: any } = { type: RegExp.$1 }
                RegExp.$2.split(',').forEach((key: string) => {
                    const kv = [] as string[]
                    kv.push(key.substring(0, key.indexOf('=')))
                    // 对 html 转义字符进行反转义
                    const a = document.createElement('a')
                    a.innerHTML = key.substring(key.indexOf('=') + 1)
                    kv.push(a.innerText)
                    info[kv[0]] = kv[1]
                })
                // 对文本消息特殊处理
                if (info.type == 'text') {
                    info.text = RegExp.$2
                        .substring(RegExp.$2.lastIndexOf('=') + 1)
                        .replaceAll('\\n', '\n')
                    // 对 html 转义字符进行反转义
                    const a = document.createElement('a')
                    a.innerHTML = info.text
                    info.text = a.innerText
                }
                // 对回复消息进行特殊处理
                if (info.type == 'reply') {
                    data.source = {
                        user_id: info.user_id,
                        seq: info.seq,
                        message: info.message,
                    }
                } else {
                    back.push(info)
                }
            }
        })
    }
    logger.debug('解析 CQ 消息结果: ' + JSON.stringify(back))
    data.message = back
    return data
}

/**
* 发送消息
* @param id 发送对象的 id
* @param type 发送对象的类型
* @param msg 消息体
* @param preShow 是否消息预显
* @param echo 回显的事件名
*/
export function parsePreviewMarkup(source: string): MsgItemElem[] {
    const result: MsgItemElem[] = []
    const tagPattern = /<([a-z][\w:-]*)\s+([^>]*?)\/?>/gi
    let last = 0
    let match: RegExpExecArray | null
    while ((match = tagPattern.exec(source)) !== null) {
        if (match.index > last) {
            result.push({ type: 'text', text: source.slice(last, match.index) })
        }
        const attrs = match[2] ?? ''
        const src = attrs.match(/src\s*=\s*(?:"([^"]*)"|'([^']*)')/i)?.[1]
            ?? attrs.match(/src\s*=\s*(?:"([^"]*)"|'([^']*)')/i)?.[2]
            ?? ''
        const name = attrs.match(/name\s*=\s*(?:"([^"]*)"|'([^']*)')/i)?.[1]
            ?? attrs.match(/name\s*=\s*(?:"([^"]*)"|'([^']*)')/i)?.[2]
            ?? ''
        const id = attrs.match(/id\s*=\s*(?:"([^"]*)"|'([^']*)')/i)?.[1]
            ?? attrs.match(/id\s*=\s*(?:"([^"]*)"|'([^']*)')/i)?.[2]
            ?? ''
        const content = attrs.match(/content\s*=\s*(?:"([^"]*)"|'([^']*)')/i)?.[1]
            ?? attrs.match(/content\s*=\s*(?:"([^"]*)"|'([^']*)')/i)?.[2]
            ?? ''
        const data = attrs.match(/data\s*=\s*(?:"([^"]*)"|'([^']*)')/i)?.[1]
            ?? attrs.match(/data\s*=\s*(?:"([^"]*)"|'([^']*)')/i)?.[2]
            ?? ''
        const tag = String(match[1] ?? '').toLowerCase()
        if (tag === 'at') {
            result.push({ type: 'at', qq: id, text: name || id })
        } else if (tag === 'quote') {
            result.push({ type: 'reply', id })
        } else if (tag === 'sharp') {
            result.push({ type: 'text', text: name ? `#${name}` : `#${id}` })
        } else if (tag === 'text') {
            result.push({ type: 'text', text: content })
        } else if (['img', 'image', 'face', 'mface', 'file', 'audio', 'video'].includes(tag)) {
            const type = tag === 'file'
                ? 'file'
                : tag === 'audio'
                    ? 'record'
                    : tag === 'video'
                        ? 'video'
                        : 'image'
            result.push({
                type,
                file: src,
                url: src,
                ...(name ? { name } : {}),
            })
        } else {
            result.push({
                type: tag,
                ...(src ? { src, file: src, url: src } : {}),
                ...(name ? { name } : {}),
                ...(content ? { content } : {}),
                ...(data ? { data } : {}),
            })
        }
        last = match.index + match[0].length
    }
    if (last < source.length) {
        result.push({ type: 'text', text: source.slice(last) })
    }
    return result.length > 0 ? result : [{ type: 'text', text: source }]
}

export function getBase64Source(item: any): string {
    const file = String(item?.file ?? '')
    const url = String(item?.url ?? '')
    if (file.startsWith('base64://')) return file.slice(9)
    if (file.startsWith('data:')) return file
    if (url.startsWith('data:')) return url
    if (url.startsWith('base64://')) return url.slice(9)
    return ''
}

export function isBase64Source(source: string): boolean {
    return source.startsWith('base64://') || source.startsWith('data:')
}

export function toPreviewImageSrc(item: any): string {
    const source = String(item?.url ?? item?.file ?? '')
    if (source.startsWith('base64://')) {
        return `data:image/png;base64,${source.slice(9)}`
    }
    if (source.startsWith('data:') || source.startsWith('http:') || source.startsWith('https:')) {
        return source
    }
    return getLocalMediaUrl(source)
}

export function getLocalMediaUrl(value: string): string {
    if (!value) return value
    const isLocalPath = value.startsWith('file:') ||
        /^[a-z]:[\\/]/i.test(value) ||
        value.startsWith('\\\\')
    if (!isLocalPath) return value
    const fileName = value
        .replace(/^file:\/\//i, '')
        .split(/[\\/]/)
        .pop() || value
    return `${location.origin}/chat-patch/api/media?file=${encodeURIComponent(fileName)}`
}

export function escapeMarkupAttr(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
}
