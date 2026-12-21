import { ChatInfoElem, MergeStackData } from '../function/elements/information'
import { defineStore } from 'pinia'
import { computed, reactive, ref } from 'vue'

export const useChatStore = defineStore('chat', () => {
    const chatInfo = ref<ChatInfoElem>({
        show: { type: '', id: 0, name: '', avatar: '' },
        info: {
            group_info: {},
            user_info: {},
            me_info: {},
            group_members: [],
            group_files: {},
            group_sub_files: {},
            jin_info: {
                list: [],
                pages: 0,
            },
        },
    })

    const messageList = ref<any[]>([])
    const membersById = computed(() => {
        const members = new Map<string, typeof chatInfo.value.info.group_members[number]>()
        for (const member of chatInfo.value.info.group_members) {
            const id = String(member.user_id)
            if (!members.has(id)) members.set(id, member)
        }
        return members
    })

    // 引用只匹配唯一的消息 ID，重复 ID 仍按找不到处理。
    const messagesById = computed(() => {
        const messages = new Map<string, any>()
        for (const message of messageList.value) {
            if (message.message_id == null) continue
            const id = String(message.message_id)
            messages.set(id, messages.has(id) ? undefined : message)
        }
        return messages
    })

    const mergeMsgStack = ref<MergeStackData[]>([])
    const mergeMessageList = ref<any[] | undefined>(undefined)
    const mergeMessageImgList = ref<any[] | undefined>(undefined)
    const sessionMessageCache = reactive(new Map<string, any[]>())

    return {
        chatInfo,
        messageList,
        membersById,
        messagesById,
        mergeMsgStack,
        mergeMessageList,
        mergeMessageImgList,
        sessionMessageCache,
    }
})
