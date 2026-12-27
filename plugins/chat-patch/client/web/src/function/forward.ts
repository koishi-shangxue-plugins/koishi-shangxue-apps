import { fetchForwardMessage, getCachedUserAvatar, requestUserAvatar } from './connect'
import { normalizeForwardCard } from './satori-model'
import { parseCQ } from './utils/msgUtil'

type Fields = Record<string, unknown>

interface ForwardSource {
    platform: string
    selfId: string
    channelId: string
}

export interface ForwardNode extends Fields {
    message_id: string
    user_id: string
    sender: { user_id: string; nickname: string; avatar: string }
    message: Fields[]
    time: number
}

function fields(value: unknown): Fields {
    return value && typeof value === 'object' ? value as Fields : {}
}

function segments(content: unknown): Fields[] {
    if (typeof content === 'string') {
        if (!content) return []
        if (!content.includes('[CQ:') && !/&#9[13];|&amp;/.test(content)) {
            return [{ type: 'text', text: content }]
        }
        content = parseCQ({ message: content }).message
    }
    if (!Array.isArray(content)) return []
    return content.flatMap((value) => {
        const segment = fields(value)
        if (typeof segment.type !== 'string') return []
        if (segment.type === 'json') {
            const data = fields(segment.data).data ?? segment.data
            return [normalizeForwardCard({ type: 'json', data })]
        }
        // OneBot 的段属性在 data 中，本地缓存的段已经是扁平结构。
        const { data, ...rest } = segment
        const item = typeof data === 'object'
            ? { ...rest, ...fields(data), type: segment.type }
            : segment
        if (item.type === 'forward') {
            return [{ ...item, id: item.id || item.resid || item.resId }]
        }
        return [item]
    })
}

function normalizeNodes(raw: unknown, source: ForwardSource, id: string): ForwardNode[] {
    if (!Array.isArray(raw)) return []
    return raw.flatMap((value, index) => {
        const node = fields(value)
        // Lagrange 返回 node.data，NapCat 直接返回带 sender 的消息。
        const item = node.data && (node.type === 'node' || (!node.message && !node.content))
            ? fields(node.data)
            : node
        const sender = fields(item.sender)
        const userId = String(sender.user_id ?? item.user_id ?? item.uin ?? '')
        const nickname = String(sender.nickname || sender.name || item.nickname || item.name || userId)
        const time = Number(item.time) || 0
        const message = segments(item.message ?? item.content ?? item.raw_message)
        if (!message.length) return []
        return [{
            ...item,
            platform: source.platform,
            self_id: source.selfId,
            channel_id: source.channelId,
            post_type: 'message',
            message_id: String(item.message_id || item.id || `forward-${id}-${index}`),
            user_id: userId,
            time: time > 1e12 ? Math.floor(time / 1000) : time,
            sender: { ...sender, user_id: userId, nickname, avatar: String(sender.avatar || '') },
            message,
        }]
    })
}

export async function resolveForwardMessageContent(
    segment: Fields,
    source: ForwardSource,
    signal: AbortSignal,
): Promise<ForwardNode[]> {
    const { platform, selfId, channelId } = source
    const id = String(segment.id || '')
    let nodes = normalizeNodes(segment.content, source, id)
    if (!nodes.length && id) {
        const raw = await fetchForwardMessage(platform, selfId, id, channelId, signal)
        if (signal.aborted) return []
        nodes = normalizeNodes(raw, source, id)
    }
    for (const node of nodes) {
        if (!node.user_id || node.sender.avatar) continue
        node.sender.avatar = getCachedUserAvatar(platform, selfId, node.user_id)
        if (!node.sender.avatar) requestUserAvatar(platform, selfId, node.user_id, node)
    }
    return nodes
}
