import SendUtil from '../../function/sender'
import { onBeforeUnmount, watch, nextTick } from 'vue'
import { Logger, LogType } from '../../function/base'
import type { ChatState } from './useChatState'
import type { ChatLayout } from './useChatLayout'
import type { ChatAttachments } from './useChatAttachments'
import type { ChatActions } from './useChatActions'

export function useChatInput(state: ChatState, layout: ChatLayout, attachments: ChatAttachments, actions: ChatActions) {
    const {
        settingsStore, chatStore, tags, msg,
        atFindList, atSelectedIndex, atScrollTimer, atScrollInterval,
    } = state

    const { scheduleResizeMainInput } = layout

    const { addSpecialMsg } = attachments

    const { toMainInput, sendMsg } = actions

    let compositionTimer: ReturnType<typeof setTimeout> | undefined

    function releaseKeys() {
        clearTimeout(compositionTimer)
        if (atScrollTimer.value !== null) clearTimeout(atScrollTimer.value)
        if (atScrollInterval.value !== null) clearInterval(atScrollInterval.value)
        atScrollTimer.value = null
        atScrollInterval.value = null
    }

    watch(() => state.props.chat, releaseKeys)
    onBeforeUnmount(releaseKeys)

    function mainKey(event: KeyboardEvent) {
        if (mainAtKey(event)) return

        if(tags.value.onAtFind) return
        if (event.key !== 'Enter') return
        let canSend = false
        switch (settingsStore.sysConfig.send_key) {
            case 'none':
                if (event.shiftKey) break
                if (event.ctrlKey) break
                if (event.altKey) break
                if (event.metaKey) break
                canSend = true
                break
            case 'shift':
                if (!event.shiftKey) break
                canSend = true
                break
            case 'ctrl':
                if (!event.ctrlKey) break
                canSend = true
                break
            case 'alt':
                if (!event.altKey) break
                canSend = true
                break
            case 'meta':
                if (!event.metaKey) break
                canSend = true
                break
        }

        if(canSend && tags.value.sendTag != 'PASS') {
            tags.value.sendTag = 'READY'
        }

        if (tags.value.sendTag == 'READY' && msg.value !== '') {
            event.preventDefault()
            sendMsg()
        } else {
            if(event.key === 'Enter' &&
                (event.ctrlKey || event.metaKey || event.altKey)) {
                msg.value += '\n'
            }
        }

        tags.value.sendTag = 'REFUSE'
    }

    function mainAtKey(event: KeyboardEvent) {
        if (!tags.value.onAtFind) return false

        if (event.keyCode === 38 || event.keyCode === 40) {
            event.preventDefault()
            const direction = event.keyCode === 38 ? -1 : 1
            moveAtSelection(direction)
            if (atScrollTimer.value !== null) return true
            atScrollTimer.value = setTimeout(() => {
                atScrollInterval.value = setInterval(() => {
                    moveAtSelection(direction)
                }, 50)
            }, 300)
            return true
        }

        if (event.keyCode === 13) {
            event.preventDefault()
            const selectedMember = atFindList.value?.[atSelectedIndex.value]
            if (selectedMember) {
                choiceAt(selectedMember.user_id)
            }
            return true
        }

        if (event.keyCode === 27) {
            event.preventDefault()
            tags.value.onAtFind = false
            atFindList.value = null
            atSelectedIndex.value = 0
            return true
        }

        return false
    }

    function handleCompositionStart() {
        clearTimeout(compositionTimer)
        tags.value.sendTag = 'REFUSE'
    }

    function handleCompositionEnd() {
        tags.value.sendTag = 'PASS'
        clearTimeout(compositionTimer)
        compositionTimer = setTimeout(() => { tags.value.sendTag = 'REFUSE' }, 50)
    }

    function mainKeyUp(event: KeyboardEvent) {
        const logger = new Logger()

        if (event.keyCode === 27) {
            return
        }

        if (event.keyCode === 38 || event.keyCode === 40) {
            if (atScrollTimer.value !== null) {
                clearTimeout(atScrollTimer.value)
                atScrollTimer.value = null
            }
            if (atScrollInterval.value !== null) {
                clearInterval(atScrollInterval.value)
                atScrollInterval.value = null
            }
        }

        if (tags.value.checkNewLineFlag){
            tags.value.checkNewLineFlag = false
            if (msg.value == '\n'){
                msg.value = ''
                scheduleResizeMainInput()
            }
        }

        if (tags.value.onAtFind && atFindList.value && atFindList.value.length > 0) {
            if (event.keyCode === 38 || event.keyCode === 40 || event.keyCode === 13 || event.keyCode === 27) {
                return
            }
        }

        if (event.keyCode != 13) {
            const lastInput = msg.value.substring(msg.value.length - 1)
            if (
                !tags.value.onAtFind &&
                lastInput == '@' &&
                chatStore.chatInfo.info.group_members.length > 0 &&
                chatStore.chatInfo.show.type == 'group'
            ) {
                logger.add(LogType.UI, '开始匹配群成员列表 ……')
                tags.value.onAtFind = true
                atSelectedIndex.value = 0
            }
            if (tags.value.onAtFind) {
                if (msg.value.lastIndexOf('@') < 0) {
                    logger.add(LogType.UI, '匹配群成员列表被打断 ……')
                    tags.value.onAtFind = false
                    atFindList.value = null
                    atSelectedIndex.value = 0
                } else {
                    const atInfo = msg.value
                        .substring(msg.value.lastIndexOf('@') + 1)
                        .toLowerCase()
                    atFindList.value = chatStore.chatInfo.info.group_members
                            .filter((item) => { return (
                                    (item.card != '' && item.card != null && item.card.toLowerCase().indexOf(atInfo) >=0) ||
                                    item.nickname.toLowerCase().indexOf(atInfo) >= 0 ||
                                    atInfo ==item.user_id.toString()
                                )
                            },
                        )
                    if (atFindList.value.length == 0) {
                        atFindList.value = chatStore.chatInfo.info.group_members
                    }
                    atSelectedIndex.value = 0
                }
            }
        }
    }

    function mainSubmit(event: Event) {
        event.preventDefault()
        if (msg.value != '') {
            sendMsg()
        }
    }

    function choiceAt(id: number | string | undefined) {
        if (id != undefined) {
            msg.value = msg.value.substring(0, msg.value.lastIndexOf('@'))
            addSpecialMsg({
                msgObj: { type: 'at', qq: String(id) },
                addText: true,
            })
        }
        toMainInput()
        tags.value.onAtFind = false
        atFindList.value = null
        atSelectedIndex.value = 0
    }

    function scrollAtListToSelected() {
        nextTick(() => {
            const container = document.querySelector('.at-tag.show')
            const selectedItem = document.querySelector('.at-tag.show > div.selected')
            if (container && selectedItem) {
                const containerRect = container.getBoundingClientRect()
                const itemRect = selectedItem.getBoundingClientRect()
                if (itemRect.top < containerRect.top) {
                    selectedItem.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
                } else if (itemRect.bottom > containerRect.bottom) {
                    selectedItem.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
                }
            }
        })
    }

    function moveAtSelection(direction: number) {
        if (!atFindList.value || atFindList.value.length === 0) return
        if (direction === -1) {
            atSelectedIndex.value = atSelectedIndex.value > 0? atSelectedIndex.value - 1: atFindList.value.length - 1
        } else {
            atSelectedIndex.value = atSelectedIndex.value < atFindList.value.length - 1? atSelectedIndex.value + 1: 0
        }
        scrollAtListToSelected()
    }

    function selectSQIn() {
        const input = (document.getElementById( 'main-input') as HTMLTextAreaElement | HTMLInputElement | null) ??
            (document.getElementById( 'main-input-ex') as HTMLTextAreaElement | HTMLInputElement | null)
        if (
            input !== null &&
            input.selectionStart === input.selectionEnd
        ) {
            let cursurPosition = -1
            if (typeof input.selectionStart === 'number') {
                cursurPosition = input.selectionStart
            }
            const getSQCode = SendUtil.getSQList(msg.value)
            if (getSQCode != null) {
                getSQCode.forEach((item) => {
                    const start = msg.value.indexOf(item)
                    const end = start + item.length
                    if (
                        start !== -1 &&
                        cursurPosition > start &&
                        cursurPosition < end
                    ) {
                        nextTick(() => {
                            input.selectionStart = start
                            input.selectionEnd = end
                        })
                    }
                })
            }
        }
    }

    return {
        mainKey, mainAtKey, handleCompositionStart, handleCompositionEnd,
        mainKeyUp, mainSubmit, choiceAt, selectSQIn,
    }
}

export type ChatInput = ReturnType<typeof useChatInput>
