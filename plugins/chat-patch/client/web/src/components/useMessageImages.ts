import { ref } from 'vue'
import { getLocalMediaUrl } from '../function/utils/msgUtil'
import { dbGetImage, hashUrl } from '../function/utils/localHistoryUtil'
import { useAuthStore } from '../state/auth'
import { useSettingsStore } from '../state/settings'
import { backend } from '../runtime/backend'

interface ImageSource {
    type: string
    url?: string
    file?: string
}

export function useMessageImages(props: {
    readonly selecting?: boolean
    readonly data: { message_id: string | number; message: ImageSource[]; _from_local_db?: boolean }
}) {
    const authStore = useAuthStore()
    const settingsStore = useSettingsStore()
    const resolvedImages = ref({} as Record<string, string>)
    const manualImageLoads = ref({} as Record<string, boolean>)
    const pendingImageLoads = ref({} as Record<string, boolean>)

    async function loadCachedImages() {
        const selfId = authStore.loginInfo?.uin
        if (!selfId) return
        for (const seg of props.data.message) {
            const url = getImageUrl(seg)
            if (seg.type !== 'image' || !url) continue
            await loadCachedImage(url)
        }
    }

    function getImageUrl(item: { url?: string; file?: string }): string {
        return String(item?.url || item?.file || '')
    }

    async function loadCachedImage(url: string) {
        if (resolvedImages.value[url]) return resolvedImages.value[url]

        const selfId = authStore.loginInfo?.uin
        if (!selfId || !url) return undefined

        const urlHash = await hashUrl(url)
        const cached = await dbGetImage(selfId, urlHash)
        if (cached) {
            resolvedImages.value[url] =
                `data:${cached.mimeType};base64,${cached.data}`
            return resolvedImages.value[url]
        }

        return undefined
    }

    function getImgSrc(url: string): string {
        if (!url) return ''
        if (url.startsWith('base64://')) {
            return `data:image/png;base64,${url.slice(9)}`
        }
        if (url.startsWith('/chat-patch/api/media')) return url
        const localUrl = getLocalMediaUrl(url)
        if (localUrl !== url) return localUrl
        return resolvedImages.value[url] ?? backend.proxyUrl(url)
    }

    function getMediaSrc(url: string): string {
        if (!url) return ''
        if (url.startsWith('/chat-patch/api/media')) return url
        const localUrl = getLocalMediaUrl(url)
        return localUrl !== url ? localUrl : backend.proxyUrl(url)
    }

    function getImageKey(index: number, url: string) {
        return `${props.data.message_id}-${index}-${url}`
    }

    function imageLoading(key: string) {
        return pendingImageLoads.value[key] === true
    }

    function shouldShowImagePlaceholder(item: { type: string, url?: string, file?: string }, index: number) {
        if (item.type !== 'image') return false
        if (settingsStore.sysConfig.opt_no_auto_load_image !== true) return false

        return manualImageLoads.value[getImageKey(index, getImageUrl(item))] !== true
    }

    async function loadImage(item: { url?: string; file?: string }, index: number, _event?: MouseEvent) {
        if (props.selecting) return
        const url = getImageUrl(item)
        const key = getImageKey(index, url)
        if (manualImageLoads.value[key] || pendingImageLoads.value[key]) return

        pendingImageLoads.value[key] = true
        try {
            if (props.data._from_local_db) {
                await loadCachedImage(url)
            }
            manualImageLoads.value[key] = true
        } finally {
            pendingImageLoads.value[key] = false
        }
    }

    return {
        loadCachedImages, getImageUrl, getImgSrc, getMediaSrc, getImageKey,
        imageLoading, shouldShowImagePlaceholder, loadImage,
    }
}
