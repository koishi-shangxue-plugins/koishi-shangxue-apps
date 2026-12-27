import { i18n } from '../../main'
import MergePan from '../../components/MergePan.vue'
import { ref, computed, reactive, inject, useTemplateRef } from 'vue'
import { getTrueLang } from '../../function/utils/systemUtil'
import { MsgItemElem, GroupMemberInfoElem } from '../../function/elements/information'
import { useConnectionStore } from '../../state/connection'
import { useUIStore } from '../../state/ui'
import { useSettingsStore } from '../../state/settings'
import { useAuthStore } from '../../state/auth'
import { useChatStore } from '../../state/chat'
import { useContactStore } from '../../state/contact'
export type ForwardAction = 'single-message' | 'individual-messages' | 'merged-messages'

export function useChatState(props: { readonly chat: any; readonly list: any[] }) {
    const $t = i18n.global.t
    const { viewer: viewerRef } = inject<{ viewer: any }>('viewer', { viewer: null })

    const connectionStore = useConnectionStore()
    const uiStore = useUIStore()
    const settingsStore = useSettingsStore()
    const authStore = useAuthStore()
    const chatStore = useChatStore()
    const contactStore = useContactStore()
    const mergePan = useTemplateRef<InstanceType<typeof MergePan>>('mergePan')
    const msgPan = useTemplateRef<HTMLDivElement>('msgPan')
    const chatPadding = useTemplateRef<HTMLSpanElement>('chatPadding')
    const sendMore = useTemplateRef<HTMLDivElement>('sendMore')
    const mainInput = useTemplateRef<HTMLInputElement | HTMLTextAreaElement>('mainInput')
    const customElementTypeInput = useTemplateRef<HTMLInputElement>('customElementTypeInput')


    const multipleSelectList = ref<string[]>([])
    const selectedForwardAction = ref<ForwardAction>('single-message')
    const tags = ref({
        sendTag: 'REFUSE' as 'READY' | 'PASS' | 'REFUSE',
        showBottomButton: false,
        showMoreDetail: false,
        showMsgMenu: false,
        showForwardPan: false,
        openChatInfo: false,
        isReply: false,
        isJinLoading: false,
        onAtFind: false,
        menuDisplay: {
            menuSelectedMsgId: null as string | null,
            jumpToMsg: false,
            add: true,
            relpy: true,
            forward: true,
            select: true,
            copy: true,
            copySelect: false,
            copyImg: false,
            downloadImg: false as string | false,
            revoke: false,
            reedit: false,
            at: true,
            poke: false,
            remove: false,
            respond: false,
            showRespond: true,
            config: false,
        },
        search: {
            userId: -1,
            list: reactive(props.list),
        },
        msgTouch: {
            x: -1,
            y: -1,
            msgOnTouchDown: false,
            onMove: 'no',
        },
        checkNewLineFlag: false,
    })
    const details = ref([
        { open: false },
        { open: false },
        { open: false },
        { open: false },
    ])
    const msgMenus = ref<any[]>([])
    const NewMsgNum = ref(0)
    const msg = ref('')
    const customElementMode = ref(false)
    const customElementType = ref('')
    const oldMsg = ref('')
    const imgCache = ref(new Map<number, string>())
    const voiceRecording = ref(false)
    const pendingVoice = ref<MsgItemElem | null>(null)
    const voiceMenuShow = ref(false)
    const voiceRecorder = ref<MediaRecorder | null>(null)
    const sendCache = ref<MsgItemElem[]>([])
    const selectedMsg = ref<{ [key: string]: any } | null>(null)
    const selectCache = ref('')
    const atFindList = ref<GroupMemberInfoElem[] | null>(null)
    const atSelectedIndex = ref(0)
    const atScrollTimer = ref<NodeJS.Timeout | null>(null)
    const atScrollInterval = ref<NodeJS.Timeout | null>(null)
    const searchDebounceTimer = ref<NodeJS.Timeout | null>(null)
    const searchRequestId = ref(0)
    const forwardList = ref(contactStore.userList)
    const trueLang = getTrueLang()

    const HISTORY_PAGE_SIZE = 50
    const HISTORY_INITIAL_LIMIT = 100
    // 跟随实时消息时只挂载最近一批，向上翻阅时保留已展开的部分。
    const renderStart = ref(Math.max(0, props.list.length - HISTORY_INITIAL_LIMIT))
    const renderedMessages = computed(() => props.list.slice(renderStart.value))
    const shouldKeepChatAtBottom = ref(true)

    return {
        props, $t, viewerRef, connectionStore,
        uiStore, settingsStore, authStore, chatStore,
        contactStore, mergePan, msgPan, chatPadding,
        sendMore, mainInput, customElementTypeInput, multipleSelectList,
        selectedForwardAction, tags, details, msgMenus,
        NewMsgNum, msg, customElementMode, customElementType,
        oldMsg, imgCache, voiceRecording, pendingVoice,
        voiceMenuShow, voiceRecorder, sendCache, selectedMsg,
        selectCache, atFindList, atSelectedIndex, atScrollTimer,
        atScrollInterval, searchDebounceTimer, searchRequestId, forwardList,
        trueLang, HISTORY_PAGE_SIZE, HISTORY_INITIAL_LIMIT, renderStart,
        renderedMessages, shouldKeepChatAtBottom,
    }
}

export type ChatState = ReturnType<typeof useChatState>
