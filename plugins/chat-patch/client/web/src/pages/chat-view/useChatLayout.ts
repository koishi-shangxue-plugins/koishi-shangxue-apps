import { computed, onBeforeUnmount, nextTick } from 'vue'
import { scrollToMsg as scrollToRenderedMessage } from '../../function/utils/appUtil'
import { PopInfo, PopType } from '../../function/base'
import { Connector, loadChatHistoryFromCache } from '../../function/connect'
import { dbGetBefore, dbGetBeforeByTime } from '../../function/utils/localHistoryUtil'
import type { ChatState } from './useChatState'

export function useChatLayout(state: ChatState, handlers: { closeMsgMenu: () => void; closeSearch: () => void }) {
    const {
        props, $t, uiStore, settingsStore,
        authStore, chatStore, msgPan, chatPadding,
        sendMore, mainInput, tags, details,
        NewMsgNum, selectedMsg, HISTORY_PAGE_SIZE, HISTORY_INITIAL_LIMIT,
        renderStart, shouldKeepChatAtBottom,
    } = state

    const { closeMsgMenu, closeSearch } = handlers

    function scrollToMsg(id: string, animate = true) {
        if (scrollToRenderedMessage(id, animate)) return true
        if (!renderStart.value) return false
        const index = props.list.findIndex(item => 'chat-' + item.message_id === id)
        if (index < 0 || index >= renderStart.value) return false
        shouldKeepChatAtBottom.value = false
        renderStart.value = Math.max(0, index - 5)
        nextTick(() => scrollToRenderedMessage(id, animate))
        return true
    }

    function currentChatTargetKey(): string {
        const show = chatStore.chatInfo.show
        return `${String(show.type ?? '')}:${String(show.id ?? '')}:${String(show.channel_id ?? '')}`
    }

    function messageLocalTimeMs(item: any): number {
        const local = Number(item?.local_time ?? item?.timestamp_ms ?? item?.time_ms ?? 0)
        if (local) return local
        const time = Number(item?.time ?? 0)
        return Number.isFinite(time) && time > 0 ? time * 1000 : 0
    }

    let disposed = false
    async function refreshSelfHistory() {
        const id = props.chat.show.id
        if (!id || id === 0 || details.value[3].open || tags.value.showForwardPan) return
        const targetKey = currentChatTargetKey()
        const channelId = props.chat.show.type === 'group'
            ? String(props.chat.show.channel_id ?? id)
            : String(props.chat.show.channel_id ?? id)
        let cached: Record<string, unknown>[] = []
        try {
            cached = await loadChatHistoryFromCache({
                platform: String(authStore.loginInfo.platform ?? ''),
                selfId: String(authStore.loginInfo.uin ?? ''),
                channelId,
                limit: HISTORY_INITIAL_LIMIT,
            })
        } catch {
            return
        }
        if (disposed || !cached.length || String(props.chat.show.id) !== String(id) || targetKey !== currentChatTargetKey()) return

        const seen = new Set<string>()
        const addSeen = (item: any) => {
            const messageId = String(item?.message_id ?? '')
            const fakeId = String(item?.fake_message_id ?? '')
            if (messageId) seen.add(messageId)
            if (fakeId) seen.add(fakeId)
        }
        const merged = [...chatStore.messageList]
        for (const item of merged) addSeen(item)

        let added = false
        for (const item of cached) {
            const messageId = String(item.message_id ?? '')
            const fakeId = String(item.fake_message_id ?? '')
            if ((messageId && seen.has(messageId)) || (fakeId && seen.has(fakeId))) continue
            if (!messageId && !fakeId) continue
            addSeen(item)
            merged.push(item)
            added = true
        }
        if (!added) return

        merged.sort((a, b) => messageLocalTimeMs(a) - messageLocalTimeMs(b))
        chatStore.messageList.splice(0, chatStore.messageList.length, ...merged)
    }

    function startSelfRefresh() {
        if (!props.chat.show.id) return
        void refreshSelfHistory()
    }

    onBeforeUnmount(() => {
        disposed = true
        chatPaddingAfterUpdate = []
        if (bottomFrame !== null) cancelAnimationFrame(bottomFrame)
        if (resizeMainInputFrame !== null) {
            cancelAnimationFrame(resizeMainInputFrame)
            resizeMainInputFrame = null
        }
        if (chatPaddingFrame !== null) {
            cancelAnimationFrame(chatPaddingFrame)
            chatPaddingFrame = null
        }
        if (sendMoreResizeObserver !== null) {
            sendMoreResizeObserver.disconnect()
            sendMoreResizeObserver = null
        }
        if (chatLayoutObserver !== null) {
            chatLayoutObserver.disconnect()
            chatLayoutObserver = null
        }
        if (chatMediaLoadHandler !== null) {
            const pan = msgPan.value
            pan?.removeEventListener('load', chatMediaLoadHandler, true)
            pan?.removeEventListener('error', chatMediaLoadHandler, true)
            pan?.removeEventListener('loadedmetadata', chatMediaLoadHandler, true)
            pan?.removeEventListener('loadeddata', chatMediaLoadHandler, true)
            chatMediaLoadHandler = null
        }
    })

    let resizeMainInputFrame: number | null = null
    let chatPaddingFrame: number | null = null
    let sendMoreResizeObserver: ResizeObserver | null = null
    let chatLayoutObserver: ResizeObserver | null = null
    let chatMediaLoadHandler: ((event: Event) => void) | null = null
    let chatPaddingAfterUpdate: Array<() => void> = []
    // scrollHeight includes a small browser-dependent inner gap for this textarea style.
    // Keep the existing compact visual height, but make the adjustment explicit.
    const TEXTAREA_SCROLL_HEIGHT_COMPACT_OFFSET = 4

    function scheduleResizeMainInput(target?: HTMLTextAreaElement | HTMLInputElement | null, keepBottom = false) {
        // The template switches between input and textarea, so measure only after Vue
        // has applied the branch and coalesce rapid input changes into one frame.
        nextTick(() => {
            if (disposed) return
            if (resizeMainInputFrame !== null) {
                cancelAnimationFrame(resizeMainInputFrame)
            }
            resizeMainInputFrame = requestAnimationFrame(() => {
                resizeMainInputFrame = null
                resizeMainInput(target ?? mainInput.value)
                scheduleChatPaddingUpdate(keepBottom ? () => scrollBottom() : undefined)
            })
        })
    }

    function updateChatPadding() {
        const morePan = sendMore.value
        const padding = chatPadding.value
        const chatPan = msgPan.value
        if (!morePan || !padding || !chatPan) return

        const contentBlocks = Array.from(morePan.children)
            .flatMap(child => Array.from(child.children))
            .filter((child): child is HTMLElement =>
                child instanceof HTMLElement && child.offsetHeight > 0,
            )
        const contentTop = contentBlocks.length > 0? contentBlocks.reduce(
                (top, child) => Math.min(top, child.getBoundingClientRect().top),
                Number.POSITIVE_INFINITY,
            ): morePan.getBoundingClientRect().top
        const chatBottom = chatPan.getBoundingClientRect().bottom
        padding.style.height = Math.max(0, chatBottom - contentTop) + 'px'
    }

    function scheduleChatPaddingUpdate(afterUpdate?: () => void) {
        if (afterUpdate) {
            chatPaddingAfterUpdate.push(afterUpdate)
        }
        if (chatPaddingFrame !== null) {
            return
        }
        chatPaddingFrame = requestAnimationFrame(() => {
            chatPaddingFrame = null
            updateChatPadding()
            const callbacks = chatPaddingAfterUpdate
            chatPaddingAfterUpdate = []
            callbacks.forEach(callback => callback())
        })
    }

    function setupChatPaddingObserver() {
        if (sendMoreResizeObserver !== null) return
        const morePan = sendMore.value
        if (!morePan || typeof ResizeObserver === 'undefined') {
            scheduleChatPaddingUpdate()
            return
        }
        sendMoreResizeObserver = new ResizeObserver(() => {
            scheduleChatPaddingUpdate()
        })
        sendMoreResizeObserver.observe(morePan)
        scheduleChatPaddingUpdate()
    }

    function setupChatLayoutObserver() {
        const pan = msgPan.value
        if (!pan || chatLayoutObserver !== null || chatMediaLoadHandler !== null) return
        // 图片/视频加载后会改变消息高度，捕获阶段补一次贴底定位
        const keepBottom = () => {
            updateBottomButtonVisibility()
            scrollBottomAfterLayout()
        }
        chatMediaLoadHandler = keepBottom
        pan.addEventListener('load', keepBottom, true)
        pan.addEventListener('error', keepBottom, true)
        pan.addEventListener('loadedmetadata', keepBottom, true)
        pan.addEventListener('loadeddata', keepBottom, true)
        if (typeof ResizeObserver === 'undefined') return
        // 布局尺寸变化时也保持贴底，避免固定延迟漏掉异步内容
        chatLayoutObserver = new ResizeObserver(() => {
            keepBottom()
        })
        chatLayoutObserver.observe(pan)
        if (pan.firstElementChild) chatLayoutObserver.observe(pan.firstElementChild)
    }

    let bottomFrame: number | null = null
    function scrollBottomAfterLayout() {
        if (!shouldKeepChatAtBottom.value || !msgPan.value || bottomFrame !== null) return
        bottomFrame = requestAnimationFrame(() => {
            bottomFrame = null
            if (shouldKeepChatAtBottom.value && msgPan.value) scrollBottom(false)
        })
    }

    function resizeMainInput(target?: HTMLTextAreaElement | HTMLInputElement | null) {
        const input = target ?? mainInput.value
        if (!input) return
        if (settingsStore.sysConfig.send_key === 'none') {
            input.style.height = ''
            return
        }
        if (!(input instanceof HTMLTextAreaElement)) {
            input.style.height = ''
            return
        }
        const computed = getComputedStyle(input)
        const lineHeight = Number.parseFloat(computed.lineHeight)
        const fontSize = Number.parseFloat(computed.fontSize)
        const baseLineHeight = Number.isFinite(lineHeight) ? lineHeight : fontSize
        const paddingTop = Number.parseFloat(computed.paddingTop) || 0
        const paddingBottom = Number.parseFloat(computed.paddingBottom) || 0
        const borderTop = Number.parseFloat(computed.borderTopWidth) || 0
        const borderBottom = Number.parseFloat(computed.borderBottomWidth) || 0
        let minHeight = (Number.isFinite(baseLineHeight) ? baseLineHeight : 0) + paddingTop + paddingBottom + borderTop + borderBottom
        if (minHeight <= 0) {
            const fallback = input.offsetHeight || Number.parseFloat(computed.height) || fontSize
            if (fallback && Number.isFinite(fallback)) {
                minHeight = fallback
            }
        }
        if (!input.dataset.baseHeight) {
            input.dataset.baseHeight = String(minHeight)
        }

        const oldTransition = input.style.transition
        input.style.transition = 'none'
        const oldOverflow = input.style.overflow

        const baseHeight = Number.parseFloat(input.dataset.baseHeight) || minHeight
        // Fast-path: if content is empty, reset directly to baseHeight without measuring
        if (input.value === '') {
            input.style.height = baseHeight + 'px'
        } else {
            // Set overflow:hidden so scrollHeight correctly reflects content height
            input.style.overflow = 'hidden'
            input.style.height = '0px'
            const targetHeight = Math.max(input.scrollHeight - TEXTAREA_SCROLL_HEIGHT_COMPACT_OFFSET, baseHeight)
            input.style.height = targetHeight + 'px'
            input.style.overflow = oldOverflow
        }

        input.getBoundingClientRect()
        input.style.transition = oldTransition
    }
    function jumpSearchMsg() {
        closeSearch()
        // 搜索面板切换后再定位目标消息
        nextTick(() => {
            if (!selectedMsg.value) return
            scrollToMsg('chat-' + selectedMsg.value?.message_id, true)
            closeMsgMenu()
        })
    }

    function updateBottomButtonVisibility() {
        const pan = msgPan.value
        if (!pan) return
        const scrollable = pan.scrollHeight > pan.clientHeight + 1
        const atBottom = pan.scrollTop + pan.clientHeight + 10 >= pan.scrollHeight
        tags.value.showBottomButton = scrollable && !atBottom
    }

    function chatScroll(event: Event, pass: boolean) {
        if(pass) return

        const body = event.target as HTMLDivElement
        if (body.scrollTop === 0 && props.list.length > 0) {
            if (renderStart.value > 0) {
                shouldKeepChatAtBottom.value = false
                const height = body.scrollHeight
                renderStart.value = Math.max(0, renderStart.value - HISTORY_INITIAL_LIMIT)
                nextTick(() => {
                    if (body.isConnected) body.scrollTo({ top: body.scrollHeight - height, behavior: 'instant' })
                })
                return
            }
            loadMoreHistory()
        }
        const atBottom = (body.scrollTop + body.clientHeight + 10) >= body.scrollHeight
        if (atBottom) {
            shouldKeepChatAtBottom.value = true
            NewMsgNum.value = 0
            tags.value.showBottomButton = false
        } else {
            if (shouldKeepChatAtBottom.value) shouldKeepChatAtBottom.value = false
            updateBottomButtonVisibility()
        }
    }

    async function loadMoreHistory() {
        if (
            !uiStore.nowGetHistory &&
            uiStore.canLoadHistory !== false
        ) {
            const firstMsg = props.list[0]
            const firstMsgId = firstMsg.message_id
            const firstMsgTime = Number(firstMsg?.time)
            const targetKey = currentChatTargetKey()
            const isStale = () => targetKey !== currentChatTargetKey()
            const cacheBeforeTime = Number(
                firstMsg?.local_time ?? firstMsg?.timestamp_ms ?? firstMsg?.time_ms ?? 0
            ) || (Number.isFinite(firstMsgTime) ? firstMsgTime * 1000 : 0)
            const useMixedHistory =
                settingsStore.sysConfig.enable_local_history &&
                settingsStore.sysConfig.mixed_load_messages !== false
            uiStore.nowGetHistory = true
            if (useMixedHistory && Number.isFinite(firstMsgTime)) {
                uiStore.historyBeforeTime = firstMsgTime
            } else {
                uiStore.historyBeforeTime = undefined
            }
            uiStore.loadHistoryFail = false
            if (isStale()) {
                uiStore.nowGetHistory = false
                return
            }

            const channelId = String(
                chatStore.chatInfo.show.channel_id
                ?? chatStore.chatInfo.show.id
                ?? '',
            )
            if (useMixedHistory) {
                let localMsgs: Record<string, unknown>[] = []
                if (Number.isFinite(firstMsgTime)) {
                    localMsgs = await dbGetBeforeByTime(
                        authStore.loginInfo.uin,
                        channelId,
                        firstMsgTime,
                        20,
                    )
                } else {
                    localMsgs = await dbGetBefore(
                        authStore.loginInfo.uin,
                        channelId,
                        firstMsgId,
                        20,
                    )
                }
                if (isStale()) {
                    uiStore.nowGetHistory = false
                    return
                }
                if (localMsgs.length > 0) {
                    const existingIds = new Set(chatStore.messageList.map((m) => String(m.message_id ?? '')))
                    const addList = localMsgs.filter((m) => {
                        const msgId = String(m?.message_id ?? '')
                        return msgId.length === 0 || !existingIds.has(msgId)
                    })
                    if (addList.length > 0) {
                        chatStore.messageList.splice(0, 0, ...addList)
                    }
                    const boundary = props.list[addList.length] ?? props.list[addList.length - 1]
                    const seqGapAnchors = detectSeqGaps([...addList, boundary])
                    if (seqGapAnchors.length > 0) {
                        fillSeqGaps(seqGapAnchors)
                    }
                }
            }
            if (isStale()) {
                uiStore.nowGetHistory = false
                return
            }

            const cached = await loadChatHistoryFromCache({
                platform: String(authStore.loginInfo.platform ?? ''),
                selfId: String(authStore.loginInfo.uin ?? ''),
                channelId,
                limit: HISTORY_PAGE_SIZE,
                beforeTimeMs: cacheBeforeTime > 0 ? cacheBeforeTime : undefined,
            })
            if (isStale()) {
                uiStore.nowGetHistory = false
                return
            }
            const existingIds = new Set(chatStore.messageList.map((m) => String(m.message_id ?? '')))
            const addList = cached.filter((m) => {
                const msgId = String(m.message_id ?? '')
                return msgId.length === 0 || !existingIds.has(msgId)
            })
            if (addList.length > 0) {
                chatStore.messageList.splice(0, 0, ...addList)
            }
            if (cached.length < HISTORY_PAGE_SIZE) {
                uiStore.canLoadHistory = false
            }
            uiStore.nowGetHistory = false
        }
    }

    function detectSeqGaps(msgs: any[]): string[] {
        const gaps: string[] = []
        for (let i = 0; i < msgs.length - 1; i++) {
            const seqA: number | null = msgs[i].message_seq ?? msgs[i].seq ?? null
            const seqB: number | null = msgs[i + 1].message_seq ?? msgs[i + 1].seq ?? null
            if (seqA == null || seqB == null) return []
            if (seqB - seqA > 1) {
                gaps.push(msgs[i + 1].message_id)
            }
        }
        return gaps
    }

    function fillSeqGaps(anchorMsgIds: string[]) {
        const type = chatStore.chatInfo.show.type
        const id = chatStore.chatInfo.show.id
        const channelId = String(chatStore.chatInfo.show.channel_id ?? id)
        const guildId = String(chatStore.chatInfo.show.guild_id ?? id)
        let name: string
        if (authStore.jsonMap.message_list && type != 'group') {
            name = authStore.jsonMap.message_list.private_name
        } else {
            name = authStore.jsonMap.message_list?.name
        }
        for (const anchorMsgId of anchorMsgIds) {
            Connector.send(
                name ?? 'get_chat_history',
                {
                    group_id: type == 'group' ? (guildId || id) : undefined,
                    guild_id: type == 'group' ? (guildId || id) : undefined,
                    channel_id: channelId,
                    user_id: type != 'group' ? id : undefined,
                    message_id: anchorMsgId,
                    count: 20,
                },
                'getChatHistoryGapFill_' + anchorMsgId,
            )
        }
    }

    function scrollTo(where: number | undefined, showAnimation = true) {
        const pan = document.getElementById('msgPan')
        if (pan !== null && where) {
            if (showAnimation === false) {
                pan.style.scrollBehavior = 'unset'
            } else {
                pan.style.scrollBehavior = 'smooth'
            }
            pan.scrollTop = where
            pan.style.scrollBehavior = 'smooth'
        }
    }

    function scrollBottom(showAnimation = false) {
        const pan = document.getElementById('msgPan')
        if (pan !== null) {
            scrollTo(pan.scrollHeight, showAnimation)
        }
    }

    function scrollToMsgLocal(message_id: string) {
        if (!scrollToMsg(message_id, true)) {
            new PopInfo().add(PopType.INFO, $t('无法定位上下文'))
        }
    }

    function imgLoadedScroll(height: number) {
        const pan = document.getElementById('msgPan')
        if(pan) {
            if(props.list.length <= 20 && !tags.value.showBottomButton) {
                scrollBottom()
            } else {
                scrollTo(pan.scrollTop + height, false)
            }
        }
    }

    return {
        scrollToMsg, startSelfRefresh, scheduleResizeMainInput, setupChatPaddingObserver,
        setupChatLayoutObserver, scrollBottomAfterLayout, jumpSearchMsg, updateBottomButtonVisibility,
        chatScroll, scrollTo, scrollBottom, scrollToMsgLocal,
        imgLoadedScroll,
    }
}

export type ChatLayout = ReturnType<typeof useChatLayout>
