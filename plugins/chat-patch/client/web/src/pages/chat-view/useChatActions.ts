import app from '../../main'
import SendUtil from '../../function/sender'
import { buildCustomElement } from '../../function/custom-element'
import { onBeforeUnmount, watch, nextTick, reactive } from 'vue'
import { shouldAutoFocus } from '../../function/utils/appUtil'
import { getViewTime } from '../../function/utils/systemUtil'
import { getMsgRawTxt, sendMsgRaw, getDifferencesWithRanges } from '../../function/utils/msgUtil'
import { Logger, LogType, PopInfo, PopType } from '../../function/base'
import { Connector } from '../../function/connect'
import { MsgItemElem } from '../../function/elements/information'
import { dbSearchMessages } from '../../function/utils/localHistoryUtil'
import { Img } from '../../function/model/img'
import type { ChatState } from './useChatState'
import type { ChatLayout } from './useChatLayout'
import type { ChatAttachments } from './useChatAttachments'
import type { MessageMenu } from './useMessageMenu'

export function useChatActions(state: ChatState, layout: ChatLayout, attachments: ChatAttachments, menu: MessageMenu) {
    const {
        props, $t, viewerRef, uiStore,
        settingsStore, authStore, chatStore, mergePan,
        mainInput, customElementTypeInput, multipleSelectList, tags,
        details, NewMsgNum, msg, customElementMode,
        customElementType, oldMsg, imgCache, pendingVoice,
        voiceMenuShow, sendCache, searchDebounceTimer, searchRequestId,
        shouldKeepChatAtBottom,
    } = state

    const {
        scheduleResizeMainInput, scrollBottomAfterLayout, updateBottomButtonVisibility, scrollTo,
        scrollBottom, scrollToMsgLocal,
    } = layout

    const {
        mediaToken, deleteImg, addSpecialMsg, runSelectImg,
        runSelectFile,
    } = attachments

    const { replyMsg, cancelReply } = menu

    function openChatInfoPan() {
        tags.value.openChatInfo = !tags.value.openChatInfo
        if (tags.value.openChatInfo) {
            if (
                props.chat.show.type === 'group' &&
                props.chat.info.group_info?.gc !== props.chat.show.id
            ) {
                const url = `https://qinfo.clt.qq.com/cgi-bin/qun_info/get_group_info_all?gc=${props.chat.show.id}&bkn=${authStore.loginInfo.bkn}`
                Connector.send(
                    'http_proxy',
                    { url: url },
                    'getMoreGroupInfo',
                )
            } else if (
                props.chat.show.type === 'user' &&
                props.chat.info.user_info?.uin !== props.chat.show.id
            ) {
                const userInfo = authStore.jsonMap?.friend_info?.name
                if(userInfo != undefined) {
                    Connector.send(
                        userInfo,
                        { user_id: props.chat.show.id },
                        'getMoreUserInfo',
                    )
                }
            }
            const noticeName = authStore.jsonMap?.group_notices?.name
            if (
                props.chat.show.type === 'group' &&
                (props.chat.info.group_notices === undefined ||
                    Object.keys(props.chat.info.group_notices ?? {}).length ===
                        0)
            ) {
                if (noticeName) {
                    Connector.send(
                        noticeName,
                        { group_id: props.chat.show.id },
                        'getGroupNotices',
                    )
                }
            }
            if (props.chat.show.type === 'group' && Object.keys(props.chat.info.group_files ?? {}).length === 0) {
                const name = authStore.jsonMap.group_files?.name
                if(name) {
                    Connector.send(name, {
                        group_id: props.chat.show.id
                    }, 'getGroupFiles')
                }
            }
        }
    }

    function toMainInput() {
        const input = (document.getElementById( 'main-input') as HTMLTextAreaElement | HTMLInputElement) ??
            (document.getElementById( 'main-input-ex') as HTMLTextAreaElement | HTMLInputElement)
        if (input !== null) {
            input.focus()
        }
    }

    function sendMsg(echo = 'sendMsgBack') {
        if (details.value[3].open) {
            return
        }
        details.value.forEach((item) => {
            item.open = false
        })

        if (pendingVoice.value) {
            const voice = pendingVoice.value
            pendingVoice.value = null
            voiceMenuShow.value = false
            if (props.chat.show.temp) {
                sendMsgRaw(
                    props.chat.show.id + '/' + props.chat.show.temp,
                    props.chat.show.type,
                    [voice],
                    true,
                    echo,
                )
            } else {
                sendMsgRaw(
                    props.chat.show.id,
                    props.chat.show.type,
                    [voice],
                    true,
                    echo,
                )
            }
            msg.value = ''
            sendCache.value = []
            imgCache.value.clear()
            return
        }

        if (customElementMode.value) {
            const customElement = buildCustomElement(
                customElementType.value,
                msg.value,
            )
            if (!customElement) {
                new PopInfo().add(PopType.ERR, $t('请输入元素类型和内容'))
                return
            }
            const parsedMsg = customElement.toString()
            if (props.chat.show.temp) {
                sendMsgRaw(
                    props.chat.show.id + '/' + props.chat.show.temp,
                    props.chat.show.type,
                    parsedMsg,
                    true,
                    echo,
                )
            } else {
                sendMsgRaw(
                    props.chat.show.id,
                    props.chat.show.type,
                    parsedMsg,
                    true,
                    echo,
                )
            }
            customElementType.value = ''
            msg.value = ''
            sendCache.value = []
            imgCache.value.clear()
            scrollBottom()
            cancelReply()
            scheduleResizeMainInput(undefined, true)
            nextTick(() => customElementTypeInput.value?.focus())
            return
        }

        for (const [key, base64data] of imgCache.value) {
            sendCache.value[key] = {
                type: 'image',
                file: 'base64://' + base64data.substring(
                    base64data.indexOf('base64,') + 7,
                    base64data.length
                )
            }
        }
        const parsedMsg = SendUtil.parseMsg(
            msg.value,
            sendCache.value,
            [],
        )
        if (props.chat.show.temp) {
            sendMsgRaw(
                props.chat.show.id + '/' + props.chat.show.temp,
                props.chat.show.type,
                parsedMsg,
                true,
                echo,
            )
        } else {
            sendMsgRaw(
                props.chat.show.id,
                props.chat.show.type,
                parsedMsg,
                true,
                echo,
            )
        }
        tags.value.checkNewLineFlag = true
        msg.value = ''
        sendCache.value = []
        imgCache.value.clear()
        scrollBottom()
        cancelReply()
        scheduleResizeMainInput(undefined, true)
    }

    function updateList(newLength: number, oldLength: number) {
        if (oldLength == 0 && newLength > 0) {
            const name =
                authStore.jsonMap.set_message_read?.name ?? undefined
            if (!name) return
            let private_name =
                authStore.jsonMap.set_message_read?.private_name ??
                name
            if (!private_name) private_name = name
            if (chatStore.chatInfo.show.type == 'group') {
                Connector.send(
                    name,
                    {
                        group_id: props.chat.show.id,
                        message_id:
                            props.list[props.list.length - 1].message_id,
                    },
                    'setMessageRead',
                )
            } else {
                Connector.send(
                    private_name,
                    {
                        user_id: props.chat.show.id,
                        message_id:
                            props.list[props.list.length - 1].message_id,
                    },
                    'setMessageRead',
                )
            }
            if(shouldAutoFocus()) {
                toMainInput()
            }
        }

        if (
            tags.value.showBottomButton &&
            !uiStore.nowGetHistory &&
            oldLength > 0
        ) {
            if (NewMsgNum.value !== 0) {
                NewMsgNum.value =
                    NewMsgNum.value + Math.abs(newLength - oldLength)
            } else {
                NewMsgNum.value = Math.abs(newLength - oldLength)
            }
        }
        const pan = document.getElementById('msgPan')
        if (pan !== null) {
            const height = pan.scrollHeight
            nextTick(() => {
                const newPan = document.getElementById('msgPan')
                if (newPan !== null) {
                    if (uiStore.nowGetHistory) {
                        scrollTo(
                            newPan.scrollHeight - height,
                            false,
                        )
                    }
                    if (!uiStore.nowGetHistory) {
                        if (shouldKeepChatAtBottom.value || oldLength <= 0) {
                            scrollTo(newPan.scrollHeight)
                        }
                        if (oldLength <= 0) {
                            scrollTo(newPan.scrollHeight, false)
                            scrollBottomAfterLayout()
                        }
                        updateBottomButtonVisibility()
                    }
                }

                if (
                    chatStore.chatInfo.show &&
                    chatStore.chatInfo.show.jump
                ) {
                    new Logger().debug(
                        '进入跳转至消息：' +
                            chatStore.chatInfo.show.jump,
                    )
                    scrollToMsgLocal(
                        'chat-' + chatStore.chatInfo.show.jump,
                    )
                    chatStore.chatInfo.show.jump = undefined
                }
            })
        }
    }

    function msgClick(_: Event, data: any) {
        const message_id = data.message_id
        if (multipleSelectList.value.length > 0) {
            if (multipleSelectList.value.indexOf(message_id) > -1) {
                multipleSelectList.value =
                    multipleSelectList.value.filter((item) => {
                        return item != message_id
                    })
            } else {
                multipleSelectList.value.push(message_id)
            }
        }
    }

    function delMsgs() {
        new PopInfo().add(
            PopType.INFO,
            $t('欸嘿，这个按钮只是用来占位置的'),
        )
    }

    function copyMsgs() {
        const msgList = props.list.filter((item: any) => {
            return multipleSelectList.value.indexOf(item.message_id) > -1
        })
        let msgText = ''
        let lastDate = ''
        msgList.forEach((item: any) => {
            const time = new Date(getViewTime(item.time))
            const date =
                time.getFullYear() +
                '-' +
                (time.getMonth() + 1) +
                '-' +
                time.getDate()
            if (date != lastDate) {
                msgText += '\n—— ' + date + ' ——\n'
                lastDate = date
            }
            msgText +=
                item.sender.nickname +
                ' ' +
                time.getHours() +
                ':' +
                time.getMinutes() +
                ':' +
                time.getSeconds() +
                '\n' +
                getMsgRawTxt(item) +
                '\n\n'
        })
        const popInfo = new PopInfo()
        app.config.globalProperties.$copyText(msgText).then(
            () => {
                popInfo.add(PopType.INFO, $t('复制成功'), true)
                multipleSelectList.value = []
            },
            () => {
                popInfo.add(PopType.ERR, $t('复制失败'), true)
            },
        )
    }

    async function recallMsgs() {
        const msgList = props.list.filter((item: any) => multipleSelectList.value.includes(item.message_id))
        const tasks: Promise<unknown>[] = []
        for (const msgItem of msgList) {
            const msgId = msgItem.message_id
            const channelId = String(
                msgItem.channel_id
                ?? msgItem.channelId
                ?? chatStore.chatInfo.show.channel_id
                ?? props.chat.show.id,
            )
            tasks.push(Connector.callApi('delete_msg', { channel_id: channelId, message_id: msgId }))
        }
        multipleSelectList.value = []
        await Promise.all(tasks)
    }

    function showJin() {
        details.value[2].open = !details.value[2].open
        if (chatStore.chatInfo.info.jin_info.list.length == 0) {
            const name =
                authStore.jsonMap?.group_essence?.name ??
                'get_essence_msg_list'
            Connector.send(
                name,
                {
                    group_id: props.chat.show.id,
                    pages: 0,
                },
                'getJin',
            )
        }
        tags.value.showMoreDetail = !tags.value.showMoreDetail
    }

    async function handleInput(event: Event) {
        const input = event.target as HTMLInputElement
        scheduleResizeMainInput(input)

        const diff = getDifferencesWithRanges(msg.value, oldMsg.value)
        let { end, str } = { end: 0, str: '' }
        if(diff.length > 0) {
            ({ end, str } = diff[0])
        }

        if(str.indexOf(']') >= 0) {
            const prefix = oldMsg.value.substring(0, end)
            const imageTokenIndex = prefix.lastIndexOf('[图片]')
            if (imageTokenIndex >= 0 && imageTokenIndex < end) {
                let imageOrdinal = 0
                let cursor = -1
                while ((cursor = prefix.indexOf('[图片]', cursor + 1)) >= 0) {
                    imageOrdinal++
                }
                const imageIndices = sendCache.value
                    .map((segment, index) => segment?.type === 'image' ? index : -1)
                    .filter((index) => index >= 0)
                const imageIndex = imageIndices[imageOrdinal - 1]
                if (imageIndex !== undefined && imgCache.value.has(imageIndex)) {
                    deleteImg(imageIndex)
                }
            }
            const sqIndex = oldMsg.value.substring(0, end).lastIndexOf('[SQ:')
            if(sqIndex >= 0 && sqIndex < end) {
                const msgHas = oldMsg.value.substring(sqIndex)
                const sq = oldMsg.value.slice(sqIndex, msgHas.indexOf(']') + sqIndex + 1)
                const numStr = sq.replace('[SQ:', '').replace(']', '')
                const num = Number(numStr)
                if(!isNaN(num) && imgCache.value.has(num)) {
                    deleteImg(num)
                }
            }
            const atMatch = oldMsg.value.substring(0, end).match(/\[@[^\]]+\]$/)
            if (atMatch) {
                const atIndex = sendCache.value.findIndex((segment) => segment?.type === 'at')
                if (atIndex >= 0) sendCache.value.splice(atIndex, 1)
            }
        }

        if (details.value[3].open) {
            if (searchDebounceTimer.value) {
                clearTimeout(searchDebounceTimer.value)
                searchDebounceTimer.value = null
            }
            const value = input.value
            if (value.length == 0) {
                searchRequestId.value++
                tags.value.search.list = reactive(props.list)
            } else if (settingsStore.sysConfig.enable_local_history) {
                const requestId = ++searchRequestId.value
                searchDebounceTimer.value = setTimeout(async () => {
                    const results = await dbSearchMessages(
                        authStore.loginInfo.uin,
                        chatStore.chatInfo.show.channel_id
                        ?? chatStore.chatInfo.show.id,
                        value,
                    )
                    if (requestId !== searchRequestId.value || !details.value[3].open) return
                    tags.value.search.list = results
                }, 180)
            } else {
                searchRequestId.value++
                tags.value.search.list = props.list.filter(
                    (item: any) => {
                        const rawMessage = getMsgRawTxt(item)
                        return rawMessage.indexOf(value) !== -1
                    },
                )
            }
        }
    }

    let mergeTimer: ReturnType<typeof setTimeout> | undefined
    function cancelPendingActions() {
        clearTimeout(mergeTimer)
        if (searchDebounceTimer.value) clearTimeout(searchDebounceTimer.value)
        searchDebounceTimer.value = null
        searchRequestId.value++
    }

    watch(() => state.props.chat, cancelPendingActions)
    onBeforeUnmount(cancelPendingActions)

    function openSearch() {
        details.value[3].open = !details.value[3].open
        tags.value.showMoreDetail = !tags.value.showMoreDetail
    }

    function closeSearch() {
        if (searchDebounceTimer.value) {
            clearTimeout(searchDebounceTimer.value)
            searchDebounceTimer.value = null
        }
        searchRequestId.value++
        details.value[3].open = !details.value[3].open
        msg.value = ''
        tags.value.search.list = reactive(props.list)
        scheduleResizeMainInput()
    }

    function sendPoke(userId: number) {
        if (authStore.jsonMap.poke) {
            let name = authStore.jsonMap.poke?.name
            if (
                props.chat.show.type == 'user' &&
                authStore.jsonMap.poke.private_name
            ) {
                name = authStore.jsonMap.poke.private_name
            }
            Connector.send(
                name,
                {
                    user_id: userId,
                    group_id: props.chat.show.id,
                },
                'sendPoke',
            )
        }
        tags.value.showMoreDetail = false
        tags.value.menuDisplay.poke = false
    }

    function reedit(msgData: any) {
        msg.value = ''
        sendCache.value = []
        imgCache.value.clear()
        cancelReply()
        for (const seg of msgData.message) {
            if (seg.type === 'text') {
                msg.value += seg.text
            } else if (seg.type === 'reply') {
                const foundMsg = props.list.find((item: any) => item.message_id == seg.id)
                if (!foundMsg) continue
                replyMsg(foundMsg)
            } else if (seg.type === 'record' || seg.type === 'audio') {
                pendingVoice.value = {
                    ...seg,
                    name: seg.name || $t('语音'),
                } as MsgItemElem
                msg.value = ''
                sendCache.value = []
                imgCache.value.clear()
            } else {
                addSpecialMsg({
                    addText: false,
                    msgObj: seg,
                })
                msg.value += mediaToken(sendCache.value.length - 1)
            }
        }
        toMainInput()
    }

    function jinScroll(event: Event) {
        const body = event.target as HTMLDivElement
        if (
            body.scrollTop + body.clientHeight === body.scrollHeight &&
            !tags.value.isJinLoading
        ) {
            if (props.chat.info.jin_info.is_end == false) {
                tags.value.isJinLoading = true
                const name =
                    authStore.jsonMap?.group_essence?.name ??
                    'get_essence_msg_list'
                Connector.send(
                    name,
                    {
                        group_id: props.chat.show.id,
                        pages: props.chat.info.jin_info.pages + 1,
                    },
                    'getJin',
                )
            }
        }
    }

    function viewerEssImg(url: string) {
        if (!viewerRef?.value) return
        viewerRef.value.open(new Img(url))
    }

    function toggleCustomElementMode() {
        if (pendingVoice.value) return
        customElementMode.value = !customElementMode.value
        details.value.forEach((item) => {
            item.open = false
        })
        tags.value.showMoreDetail = false
        voiceMenuShow.value = false
        tags.value.onAtFind = false
        nextTick(() => {
            const input = customElementMode.value
                ? customElementTypeInput.value
                : mainInput.value
            input?.focus()
            scheduleResizeMainInput()
        })
    }

    function moreFunClick(type = 'default') {
        let hasOpen = false
        details.value.forEach((item) => {
            if (item.open) hasOpen = true
            item.open = false
        })
        if (hasOpen) return
        if (tags.value.showMoreDetail) {
            tags.value.showMoreDetail = false
            return
        }
        switch(type) {
            case 'default': tags.value.showMoreDetail = true; break
            case 'img': runSelectImg(); break
            case 'file': runSelectFile(); break
            case 'face': details.value[1].open = !details.value[1].open; break
        }
    }

    function getTargetWin(): HTMLDivElement | undefined {
        const chatPan = document.getElementById('chat-pan')
        if (!chatPan) return
        if(tags.value.openChatInfo) {
            return chatPan.getElementsByClassName('chat-info-pan')[0] as HTMLDivElement
        } else if(mergePan.value?.isMergeOpen()) {
            return chatPan.getElementsByClassName('merge-pan')[0] as HTMLDivElement
        } else {
            return chatPan as HTMLDivElement
        }
    }

    function exitWin() {
        if(tags.value.openChatInfo) {
            openChatInfoPan()
        } else if(mergePan.value?.isMergeOpen()) {
            mergePan.value?.closeMergeMsg()
            clearTimeout(mergeTimer)
            mergeTimer = setTimeout(() => {
                const chatPan = document.getElementById('chat-pan')
                const mergePanEl = chatPan?.getElementsByClassName('merge-pan')[0] as HTMLDivElement
                if(mergePanEl) {
                    mergePanEl.style.transform = ''
                }
            }, 500)
        } else {
            chatStore.chatInfo.show.id = 0
            uiStore.openSideBar = true
            new Logger().add(LogType.UI, '右滑打开侧边栏触发完成')
        }
    }

    return {
        openChatInfoPan, toMainInput, sendMsg, updateList,
        msgClick, delMsgs, copyMsgs, recallMsgs,
        handleInput, openSearch, closeSearch, sendPoke,
        reedit, jinScroll, viewerEssImg, toggleCustomElementMode,
        moreFunClick, getTargetWin, exitWin,
    }
}

export type ChatActions = ReturnType<typeof useChatActions>
