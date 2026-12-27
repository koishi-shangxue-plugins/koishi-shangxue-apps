<template>
    <div class="msg-raw-forward" @click="openMerge">
        <span>{{ $t('群聊的聊天记录') }}</span>
        <div class="forward-msg">
            <template v-if="nodes.length">
                <div v-for="(node, index) in nodes.slice(0, 3)" :key="index">
                    {{ node.sender.nickname || $t('未知') }}: {{ getMsgRawTxt(node) }}
                </div>
            </template>
            <div v-else>{{ loading ? $t('加载中') : $t('无法加载内容') }}</div>
        </div>
        <div>
            <span v-if="nodes.length">{{ $t('查看 {count} 条转发消息', { count: nodes.length }) }}</span>
            <span v-else>{{ $t('查看合并转发消息') }}</span>
        </div>
    </div>
</template>

<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue'
import { i18n } from '../main'
import { PopInfo, PopType } from '../function/base'
import { resolveForwardMessageContent, type ForwardNode } from '../function/forward'
import { getMsgRawTxt } from '../function/utils/msgUtil'
import { useAuthStore } from '../state/auth'
import { useChatStore } from '../state/chat'

const props = defineProps<{
    segment: Record<string, unknown>
    data: Record<string, unknown>
    selecting?: boolean
}>()
const $t = i18n.global.t
const auth = useAuthStore()
const chat = useChatStore()
const nodes = shallowRef<ForwardNode[]>([])
const loading = ref(false)
let pending: Promise<void> | undefined
let controller: AbortController
let opening = false

function load() {
    if (pending) return pending
    const { segment, data } = props
    const { signal } = controller
    loading.value = true
    pending = resolveForwardMessageContent(segment, {
        platform: String(data.platform || auth.loginInfo.platform || ''),
        selfId: String(data.self_id || data.selfId || auth.loginInfo.uin || ''),
        channelId: String(data.channel_id || data.channelId || chat.chatInfo.show.channel_id || data.group_id || ''),
    }, signal).then((result) => {
        if (signal.aborted || !result.length) return
        nodes.value = result
        segment.content = result
    }).catch(() => {
        // 预览失败时保留卡片，点击可重新请求。
    }).finally(() => {
        if (signal.aborted) return
        loading.value = false
        pending = undefined
    })
    return pending
}

// 复用卡片或卸载时取消旧请求，防止切换会话后弹出旧记录。
watch(() => props.segment, (_, __, onCleanup) => {
    controller = new AbortController()
    onCleanup(() => controller.abort())
    pending = undefined
    opening = false
    nodes.value = []
    void load()
}, { immediate: true })

async function openMerge() {
    if (props.selecting || opening) return
    const { signal } = controller
    const parent = chat.mergeMsgStack.at(-1)
    opening = true
    if (!nodes.value.length) await load()
    if (signal.aborted) return
    opening = false
    if (props.selecting || parent !== chat.mergeMsgStack.at(-1)) return
    if (!nodes.value.length) {
        new PopInfo().add(PopType.ERR, $t('无法获取合并转发内容'))
        return
    }

    const imageList = []
    for (const node of nodes.value) {
        for (const item of node.message) {
            if (item.type !== 'image') continue
            imageList.push({
                index: imageList.length,
                message_id: node.message_id,
                img_url: String(item.url || item.file || ''),
            })
        }
    }
    chat.mergeMsgStack.push({
        messageList: nodes.value,
        imageList,
        placeCache: 0,
        forwardId: String(props.segment.id || props.data.message_id || ''),
    })
}
</script>
