import app from '../../main'
import Option, { get } from '../../function/option'
import MsgBody from '../../components/MsgBody.vue'
import { onBeforeUnmount, watch, markRaw, nextTick, toRaw } from 'vue'
import { downloadFile } from '../../function/utils/appUtil'
import { copyToClipboard } from '../../function/utils/systemUtil'
import { getMsgRawTxt, sendMsgRaw, getImageUrlData, updateBaseOnMsgList } from '../../function/utils/msgUtil'
import { Logger, PopInfo, PopType } from '../../function/base'
import { Connector, saveSentSelfMessage, sendForwardMessage } from '../../function/connect'
import { UserFriendElem, UserGroupElem, MenuEventData } from '../../function/elements/information'
import { backend } from '../../runtime/backend'
import { normalizeSessionId } from '../../function/utils/sessionUtil'
import type { ChatState, ForwardAction } from './useChatState'
import type { ChatLayout } from './useChatLayout'
import type { ChatAttachments } from './useChatAttachments'

export function useMessageMenu(state: ChatState, layout: ChatLayout, attachments: ChatAttachments, handlers: { toMainInput: () => void; reedit: (data: Record<string, unknown>) => void }) {
    const {
        props, $t, uiStore, authStore,
        chatStore, contactStore, multipleSelectList, selectedForwardAction,
        tags, details, sendCache, selectedMsg,
        selectCache, forwardList,
    } = state

    const { scrollToMsg } = layout

    const { addSpecialMsg } = attachments

    const { toMainInput, reedit } = handlers

    function showMsgMeun(event: MenuEventData, data: any) {
        clearMenuTimer()
        selectedMsg.value = data
        tags.value.menuDisplay.menuSelectedMsgId = data.message_id

        if (Option.get('log_level') === 'debug') {
            new Logger().debug('右击消息：' + data)
        }
        if (multipleSelectList.value.length > 0) {
            return
        }

        const menu = document.getElementById('msgMenu')
        const select = event.target as HTMLElement
        let selectUserType = 'member'
        if (
            chatStore.chatInfo.show.type == 'group' &&
            chatStore.chatInfo.info.group_members
        ) {
            chatStore.chatInfo.info.group_members.forEach(
                (item: any) => {
                    if (item.user_id == data.sender.user_id) {
                        selectUserType = item.role
                    }
                },
            )
        }

        if (menu !== null && data !== null) {
            if (get('close_respond') == true) {
                tags.value.menuDisplay.showRespond = false
            }
            if (
                select.nodeName == 'IMG' &&
                (select as HTMLImageElement).name == 'avatar'
            ) {
                Object.keys(tags.value.menuDisplay).forEach(
                    (name: string) => {
                        Reflect.set(tags.value.menuDisplay, name, false)
                    },
                )
                tags.value.menuDisplay.showRespond = false
                tags.value.menuDisplay.at = true
                tags.value.menuDisplay.poke = true
                tags.value.menuDisplay.remove = true
                if (
                    chatStore.chatInfo.show.type != 'group' ||
                    data.sender.user_id === authStore.loginInfo.uin ||
                    chatStore.chatInfo.info.me_info.role === 'member' ||
                    selectUserType == 'owner' ||
                    (selectUserType == 'admin' && chatStore.chatInfo.info.me_info.role != 'owner')
                ) {
                    tags.value.menuDisplay.remove = false
                }
                if (data.sender.user_id === authStore.loginInfo.uin) {
                    tags.value.menuDisplay.at = false
                }
                if(chatStore.chatInfo.show.type == 'group' &&
                chatStore.chatInfo.info.me_info.role != 'member') {
                    tags.value.menuDisplay.config = true
                }
            } else {
                if (
                    data.sender.user_id === authStore.loginInfo.uin ||
                    chatStore.chatInfo.info.me_info.role ===
                        'admin' ||
                    chatStore.chatInfo.info.me_info.role === 'owner'
                ) {
                    tags.value.menuDisplay.revoke = true
                }
                tags.value.menuDisplay.reedit = tags.value.menuDisplay.revoke && data.sender.user_id === authStore.loginInfo.uin
                if (data.revoke === true) {
                    tags.value.menuDisplay.relpy = false
                    tags.value.menuDisplay.forward = false
                    tags.value.menuDisplay.revoke = false
                    tags.value.menuDisplay.select = false
                }
                if (details.value[3].open) {
                    Object.keys(tags.value.menuDisplay).forEach(
                        (name: string) => {
                            Reflect.set(tags.value.menuDisplay, name, false)
                        },
                    )
                    tags.value.menuDisplay.jumpToMsg = true
                }
                const selection = document.getSelection()
                const textBody = selection?.anchorNode?.parentElement
                let textMsg = null as HTMLElement | null
                let msgParent = textBody
                if (msgParent) {
                    while (msgParent.className != 'chat') {
                        if (
                            msgParent.className.startsWith('message') &&
                            msgParent.className.indexOf('-') < 0
                        ) {
                            textMsg = msgParent
                            break
                        }
                        msgParent =
                            msgParent.parentElement as HTMLDivElement
                        if (!msgParent) {
                            break
                        }
                    }
                }
                if (
                    textBody &&
                    textBody.className.indexOf('msg-text') > -1 &&
                    selection.focusNode == selection.anchorNode &&
                    textMsg &&
                    textMsg.id == data.message_id
                ) {
                    selectCache.value = selection.toString()
                    if (selectCache.value.length > 0) {
                        tags.value.menuDisplay.copySelect = true
                    }
                }
                const nList = ['xml', 'json']
                data.message.forEach((item: any) => {
                    if (nList.indexOf(item.type as string) > 0) {
                        tags.value.menuDisplay.forward = false
                        tags.value.menuDisplay.add = false
                    }
                })
                if (select.nodeName == 'IMG' && (select as HTMLImageElement).src.length > 0) {
                    tags.value.menuDisplay.downloadImg = (
                        select as HTMLImageElement
                    ).src
                    if (backend.isDesktop())
                        tags.value.menuDisplay.copyImg = true
                }
            }
            const pointX = event.x
            const pointY = event.y
            menu.style.marginLeft = pointX + 'px'
            menu.style.marginTop = pointY + 'px'
            let menuWidth = menu.clientWidth
            if (tags.value.menuDisplay.showRespond) {
                const item = menu.children[0] as HTMLDivElement
                menuWidth = item.clientWidth
            }
            const maxWidth = window.innerWidth
            if (pointX + menuWidth > maxWidth + 27) {
                menu.style.marginLeft = maxWidth + 7 - menuWidth + 'px'
            }
            tags.value.showMsgMenu = true
            // 菜单真正显示后再测量，避免固定延迟漏掉布局变化
            nextTick(() => {
                const menuHeight = menu.clientHeight
                const bodyHeight = document.body.clientHeight
                if (pointY + menuHeight > bodyHeight - 20) {
                    menu.classList.add('topOut')
                    menu.style.marginTop =
                        bodyHeight - menuHeight - 10 + 'px'
                }
            })
        }
    }

    function initMenuDisplay() {
        tags.value.menuDisplay = {
            menuSelectedMsgId : null,
            jumpToMsg: false,
            add: true,
            relpy: true,
            forward: true,
            select: true,
            copy: true,
            copySelect: false,
            downloadImg: false,
            copyImg: false,
            revoke: false,
            reedit: false,
            at: false,
            poke: false,
            remove: false,
            respond: false,
            showRespond: true,
            config: false,
        }
    }

    function menuReplyMsg(closeMenu = true) {
        const msgData = selectedMsg.value
        if (!msgData) return
        replyMsg(msgData)
        if (closeMenu) {
            closeMsgMenu()
        }
    }

    function replyMsg(msgData: any) {
        const msgId = msgData.message_id
        selectedMsg.value = msgData
        addSpecialMsg({
            msgObj: { type: 'reply', id: String(msgId) },
            addText: false,
            addTop: true,
        })
        tags.value.isReply = true
        toMainInput()
    }

    function cancelReply() {
        sendCache.value = sendCache.value.filter((item) => {
            return item.type !== 'reply'
        })
        tags.value.isReply = false
    }

    function consoleLogMsg() {
        if (!selectedMsg.value) return
        const raw = selectedMsg.value?._rawSatori ?? selectedMsg.value
        try {
            // eslint-disable-next-line no-console
            console.log(JSON.stringify(raw, null, 2))
        } catch {
            // eslint-disable-next-line no-console
            console.dir(raw, { depth: null })
        }
        closeMsgMenu()
    }

    function cancelForward() {
        forwardList.value = contactStore.userList
        tags.value.showForwardPan = false
        selectedForwardAction.value = 'single-message'
        closeMsgMenu()
    }

    function contactField(data: UserFriendElem & UserGroupElem, ...keys: string[]): string {
        const record = data as unknown as Record<string, unknown>
        for (const key of keys) {
            const value = record[key]
            const text = typeof value === 'string' || typeof value === 'number' ? String(value) : ''
            if (text && text !== 'undefined') return text
        }
        return ''
    }

    function forwardDisplayName(data: UserFriendElem & UserGroupElem): string {
        if (data.group_id) {
            return contactField(data, 'group_name', 'name') || String(data.group_id)
        }
        const name = contactField(data, 'nickname', 'name', 'nick', 'username', 'remark')
            || String(data.user_id ?? '')
        const id = String(data.user_id ?? '')
        return id ? `${name}（${id}）` : name
    }

    function searchForward(event: Event) {
        const value = (event.target as HTMLInputElement).value
        forwardList.value = contactStore.userList.filter(
            (item: UserFriendElem & UserGroupElem) => {
                const rawName = item.user_id
                    ? contactField(item, 'nickname', 'name', 'nick', 'remark') || String(item.user_id)
                    : contactField(item, 'group_name', 'name') || String(item.group_id || '')
                const id = String(item.user_id ?? item.group_id ?? '')
                return (
                    rawName.toLowerCase().indexOf(value.toLowerCase()) !== -1 ||
                    (id.length > 0 && id === value)
                )
            },
        )
    }

    function showForWard(action: ForwardAction = 'single-message') {
        selectedForwardAction.value = action
        tags.value.showForwardPan = true
        const showList = [...contactStore.onMsgList].reverse()
        showList.forEach((item: any) => {
            const index = forwardList.value.indexOf(item)
            if (index > -1) {
                forwardList.value.splice(index, 1)
                forwardList.value.unshift(item)
            }
        })
        closeMsgMenu()
    }

    function forwardSelf() {
        if (selectedMsg.value) {
            const msgData = JSON.parse(JSON.stringify(selectedMsg.value))
            sendMsgRaw(
                props.chat.show.id,
                props.chat.show.type,
                msgData.message,
                true,
            )
        }
        closeMsgMenu()
    }

    function intoMultipleSelect() {
        if (selectedMsg.value) {
            multipleSelectList.value.push(selectedMsg.value.message_id)
        }
        closeMsgMenu()
    }

    function cloneMessagePayload<T>(payload: T): T {
        const rawPayload = toRaw(payload)
        if (typeof structuredClone === 'function') {
            try {
                return structuredClone(rawPayload)
            } catch {
                return JSON.parse(JSON.stringify(rawPayload))
            }
        }
        return JSON.parse(JSON.stringify(rawPayload))
    }

    function forwardMsg(data: UserFriendElem & UserGroupElem) {
        const forwardAction = selectedForwardAction.value
        const msgData = selectedMsg.value ? cloneMessagePayload(selectedMsg.value) : null
        const id = data.group_id ? data.group_id : data.user_id
        const targetId = String(id)
        const targetType = data.group_id ? 'group' : 'user'
        const targetChannelId = String(data.channel_id ?? data.channelId ?? '')
        const targetGuildId = String(data.guild_id ?? data.guildId ?? '')
        const msgList = chatStore.messageList.filter((item) => {
            return multipleSelectList.value.includes(item.message_id)
        })
        const shouldPreShow = () =>
            String(props.chat.show.id) === targetId && props.chat.show.type === targetType

        if (forwardAction !== 'single-message' && msgList.length === 0) {
            cancelForward()
            return
        }

        if (forwardAction === 'individual-messages') {
            const popInfo = {
                title: $t('逐条转发'),
                html: $t('将按顺序逐条转发 {count} 条消息，是否继续？', {
                    count: msgList.length,
                }),
                button: [
                    {
                        text: $t('取消'),
                        fun: () => {
                            uiStore.popBoxList.shift()
                        },
                    },
                    {
                        text: $t('确定'),
                        master: true,
                        fun: () => {
                            msgList.forEach((item) => {
                                sendMsgRaw(
                                    targetId,
                                    targetType,
                                    cloneMessagePayload(item.message),
                                    shouldPreShow(),
                                    'sendMsgBack',
                                    targetChannelId || undefined,
                                    targetGuildId || undefined,
                                )
                            })
                            multipleSelectList.value = []
                            uiStore.popBoxList.shift()
                            finishForward(data, id)
                        },
                    },
                ],
            }
            uiStore.popBoxList.push(popInfo)
        } else if (forwardAction === 'merged-messages') {
            const jsonMsg = {
                app: 'com.tencent.multimsg',
                meta: {
                    detail: {
                        source: $t('合并转发消息'),
                        news: [
                            ...msgList.slice(0, 3).map((item) => {
                                const name =
                                    item.sender.card &&
                                    item.sender.card != ''? item.sender.card: item.sender.nickname
                                return {
                                    text:
                                        name +
                                        ': ' +
                                        getMsgRawTxt(item),
                                }
                            }),
                        ],
                        summary: $t('查看 {count} 条转发消息', { count: msgList.length }),
                        resid: '',
                    },
                },
            }
            const previewMsg = {
                message: [
                    { type: 'json', data: JSON.stringify(jsonMsg), id: '' },
                ],
                sender: {
                    user_id: authStore.loginInfo.uin,
                    nickname: authStore.loginInfo.nickname,
                    avatar: authStore.loginInfo.avatar,
                }
            }
            const popInfo = {
                title: $t('合并转发消息'),
                template: markRaw(MsgBody),
                templateValue: markRaw({ data: previewMsg, type: 'forward' }),
                button: [
                    {
                        text: $t('取消'),
                        fun: () => {
                            uiStore.popBoxList.shift()
                        },
                    },
                    {
                        text: $t('确定'),
                        master: true,
                        fun: async () => {
                            const msgBody = msgList.map((item) => {
                                return {
                                    type: 'node',
                                    id: item.message_id,
                                    user_id: String(item.sender?.user_id ?? ''),
                                    nickname: String(item.sender?.card || item.sender?.nickname || ''),
                                    time: item.time,
                                    content: cloneMessagePayload(item.message),
                                }
                            })
                            const result = await sendForwardMessage(
                                String(authStore.loginInfo.platform ?? ''),
                                String(authStore.loginInfo.uin ?? ''),
                                targetType as 'group' | 'user',
                                targetId,
                                msgBody,
                                targetChannelId || undefined,
                            )
                            if (!result.ok) {
                                new PopInfo().add(PopType.ERR, $t('合并转发发送失败'))
                            } else {
                                // 部分 adapter 不广播机器人自身的发送事件，这里先本地补一条渲染
                                const sentTime = Date.now()
                                const sentMsg = {
                                    fake_msg: 'pending',
                                    message_id: 'forward-' + sentTime,
                                    fake_message_id: 'forward-' + sentTime,
                                    message_type: targetType,
                                    channel_type: targetType === 'group' ? 0 : 1,
                                    time: Math.floor(sentTime / 1000),
                                    local_time: sentTime,
                                    timestamp_ms: sentTime,
                                    post_type: 'message',
                                    sender: {
                                        user_id: String(authStore.loginInfo.uin ?? ''),
                                        nickname: String(authStore.loginInfo.nickname ?? ''),
                                        avatar: String(authStore.loginInfo.avatar ?? ''),
                                    },
                                    message: [{
                                        type: 'forward',
                                        id: '',
                                        content: msgBody.map((node) => ({
                                            message_id: String(node.id ?? ''),
                                            time: Number(node.time ?? Math.floor(sentTime / 1000)),
                                            sender: {
                                                user_id: String(node.user_id ?? ''),
                                                nickname: String(node.nickname ?? ''),
                                            },
                                            message: node.content ?? [],
                                        })),
                                    }],
                                    raw_message: `[${$t('聊天记录')}]`,
                                }
                                if (shouldPreShow()) {
                                    chatStore.messageList.push(sentMsg)
                                    nextTick(() => {
                                        scrollToMsg('chat-' + sentMsg.message_id, true)
                                    })
                                }
                                const sentChannelId = result.channelId || targetChannelId || targetId
                                if (result.native && !result.messageId) {
                                    // 原生路径已经由后端 before-send/发送拦截写入，缺少消息 id 时不再重复写入
                                } else {
                                    await saveSentSelfMessage({
                                        id: String(sentMsg.fake_message_id ?? ''),
                                        platform: String(authStore.loginInfo.platform ?? ''),
                                        selfId: String(authStore.loginInfo.uin ?? ''),
                                        channelId: sentChannelId,
                                        guildId: targetGuildId || undefined,
                                        channelType: targetType,
                                        messageId: result.messageId,
                                        content: String(sentMsg.raw_message ?? ''),
                                        message: sentMsg.message,
                                        forwardContent: msgBody,
                                        source: 'webui',
                                        sentAt: sentTime,
                                        timestamp: Math.floor(sentTime / 1000),
                                        timestampMs: sentTime,
                                        kind: 'forward',
                                    })
                                }
                                const targetSessionKey = targetChannelId || targetId
                                const targetSession = contactStore.baseOnMsgList.get(normalizeSessionId(targetSessionKey))
                                if (targetSession) {
                                    const preview = `[${$t('聊天记录')}]`
                                    targetSession.raw_msg_base = preview
                                    targetSession.raw_msg = targetSession.group_id
                                        ? `${String(authStore.loginInfo.nickname ?? '')}: ${preview}`
                                        : preview
                                    targetSession.time = Math.floor(sentTime / 1000)
                                    contactStore.baseOnMsgList.set(normalizeSessionId(targetSessionKey), targetSession)
                                    updateBaseOnMsgList()
                                }
                            }
                            multipleSelectList.value = []
                            uiStore.popBoxList.shift()
                            finishForward(data, id)
                        },
                    },
                ],
            }
            uiStore.popBoxList.push(popInfo)
        } else if (selectedMsg.value && msgData) {
            const popInfo = {
                title: $t('转发消息'),
                template: markRaw(MsgBody),
                templateValue: markRaw({ data: msgData, type: 'forward' }),
                button: [
                    {
                        text: $t('取消'),
                        fun: () => {
                            uiStore.popBoxList.shift()
                        },
                    },
                    {
                        text: $t('确定'),
                        master: true,
                        fun: () => {
                            sendMsgRaw(
                                targetId,
                                targetType,
                                cloneMessagePayload(msgData.message),
                                shouldPreShow(),
                                'sendMsgBack',
                                targetChannelId || undefined,
                                targetGuildId || undefined,
                            )
                            uiStore.popBoxList.shift()
                            finishForward(data, id)
                        },
                    },
                ],
            }
            uiStore.popBoxList.push(popInfo)
        }
    }

    function finishForward(data: UserFriendElem & UserGroupElem, id: string | number) {
        cancelForward()
        const sessionKey = String(data.channel_id ?? data.channelId ?? id ?? '')
        if(contactStore.baseOnMsgList.get(normalizeSessionId(sessionKey)) == undefined) {
            contactStore.baseOnMsgList.set(normalizeSessionId(sessionKey), data)
        }
        nextTick(() => {
            const user = document.getElementById('user-' + id)
            if (user) {
                user.click()
            }
        })
    }

    function sendRespond(num: number) {
        const msgData = selectedMsg.value
        if (msgData !== null) {
            const msgId = msgData.message_id
            Connector.send(
                authStore.jsonMap.send_respond?.name ?? 'send_respond',
                {
                    group_id: props.chat.show.id,
                    message_id: msgId,
                    emoji_id: String(num),
                    code: String(num),
                },
                'SendRespondBack_' + msgId + '_' + num,
            )
        }
        closeMsgMenu()
    }

    function copyMsg() {
        const msgData = selectedMsg.value
        if (msgData !== null) {
            if (!msgData.raw_message) {
                msgData.raw_message = getMsgRawTxt(msgData)
            }
            const popInfo = new PopInfo()
            app.config.globalProperties.$copyText(msgData.raw_message).then(
                () => {
                    popInfo.add(PopType.INFO, $t('复制成功'), true)
                },
                () => {
                    popInfo.add(PopType.ERR, $t('复制失败'), true)
                },
            )
        }
        closeMsgMenu()
    }

    function copySelectMsg() {
        if (selectCache.value != '') {
            const popInfo = new PopInfo()
            app.config.globalProperties
                .$copyText(selectCache.value)
                .then(
                    () => {
                        popInfo.add(PopType.INFO, $t('复制成功'), true)
                    },
                    () => {
                        popInfo.add(PopType.ERR, $t('复制失败'), true)
                    },
                )
        }
        closeMsgMenu()
    }

    async function copyImg() {
        const url = tags.value.menuDisplay.downloadImg
        if (!url) return
        closeMsgMenu()
        const { blob, buffer } = await getImageUrlData(url)
        const popInfo = new PopInfo()
        if(backend.type === 'tauri') {
            try {
                const Clipboard = await import('@tauri-apps/plugin-clipboard-manager')
                await Clipboard.writeImage(buffer)
                popInfo.add(PopType.INFO, $t('复制成功'))
            } catch(e) {
                popInfo.add(PopType.ERR, $t('复制失败'))
                new Logger().error(e as unknown as Error, '复制图片失败')
            }
        } else {
            const item = new ClipboardItem({ [blob.type]: blob })
            try {
                await copyToClipboard([item])
                popInfo.add(PopType.INFO, $t('复制成功'))
            } catch (e) {
                popInfo.add(PopType.ERR, $t('复制失败'))
                new Logger().error(e as unknown as Error, '复制图片失败')
            }
        }
    }

    function downloadImg() {
        const url = tags.value.menuDisplay.downloadImg
        if (url != false) {
            downloadFile(url as string, `img_${new Date().getTime()}.png`, () => undefined, () => undefined)
        }
        closeMsgMenu()
    }

    async function revokeMsg() {
        const msgData = selectedMsg.value
        closeMsgMenu()
        if (!msgData) {
            new PopInfo().add(PopType.ERR, $t('获取选中消息失败'))
            return
        }
        const msgId = msgData.message_id
        const channelId = String(
            msgData.channel_id
            ?? msgData.channelId
            ?? chatStore.chatInfo.show.channel_id
            ?? props.chat.show.id,
        )
        try {
            await Connector.callApi('delete_msg', { channel_id: channelId, message_id: msgId })
        } catch {
            new PopInfo().add(PopType.ERR, $t('撤回失败'))
            return
        }
        msgData.revoke = true
        msgData.revoked = true
        msgData.revokeTime = Date.now() / 1000
    }

    async function reeditMsg() {
        const msgData = selectedMsg.value
        closeMsgMenu()
        if (!msgData) {
            new PopInfo().add(PopType.ERR, $t('获取选中消息失败'))
            return
        }
        const msgId = msgData.message_id
        const channelId = String(
            msgData.channel_id
            ?? msgData.channelId
            ?? chatStore.chatInfo.show.channel_id
            ?? props.chat.show.id,
        )
        await Connector.callApi('delete_msg', { channel_id: channelId, message_id: msgId })
        reedit(msgData)
    }

    function removeUser() {
        const msgData = selectedMsg.value
        if (msgData !== null) {
            const popInfo = {
                title: $t('提醒'),
                html: `<span>${$t('真的要将 {user} 移出群聊吗', { user: msgData.sender.nickname })}</span>`,
                button: [
                    {
                        text: $t('确定'),
                        fun: () => {
                            if (msgData) {
                                Connector.send(
                                    'set_group_kick',
                                    {
                                        group_id:
                                                        chatStore.chatInfo.show
                                                            .id,
                                        user_id: msgData.sender.user_id,
                                    },
                                    'setGroupKick',
                                )
                                closeMsgMenu()
                                uiStore.popBoxList.shift()
                            }
                        },
                    },
                    {
                        text: $t('取消'),
                        master: true,
                        fun: () => {
                            uiStore.popBoxList.shift()
                        },
                    },
                ],
            }
            uiStore.popBoxList.push(popInfo)
        }
    }

    let resetTimer: ReturnType<typeof setTimeout> | undefined
    const clearMenuTimer = () => clearTimeout(resetTimer)
    watch(() => state.props.chat, clearMenuTimer)
    onBeforeUnmount(clearMenuTimer)

    function closeMsgMenu() {
        tags.value.showMsgMenu = false
        tags.value.menuDisplay.menuSelectedMsgId = null
        clearMenuTimer()
        resetTimer = setTimeout(() => {
            initMenuDisplay()
        }, 300)
    }

    return {
        showMsgMeun, initMenuDisplay, menuReplyMsg, replyMsg,
        cancelReply, consoleLogMsg, cancelForward, forwardDisplayName,
        searchForward, showForWard, forwardSelf, intoMultipleSelect,
        forwardMsg, copyMsg, copySelectMsg, copyImg,
        downloadImg, revokeMsg, reeditMsg, removeUser,
        closeMsgMenu,
    }
}

export type MessageMenu = ReturnType<typeof useMessageMenu>
