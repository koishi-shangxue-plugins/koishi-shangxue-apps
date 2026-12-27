import { computed, onScopeDispose, shallowRef, toRaw } from 'vue'
import { Img } from '../function/model/img'
import { backend } from '../runtime/backend'

interface ViewerImage {
    width: number
    height: number
    dom: HTMLImageElement
    editMode: boolean
}

async function previewSource(src: string): Promise<string> {
    if (backend.type !== 'capacitor' || !backend.function || !('plugins' in backend.function)) return src
    const http = backend.function.plugins.CapacitorHttp
    if (!http) return src
    try {
        const result: unknown = await http.get({ url: src, responseType: 'blob' })
        if (result && typeof result === 'object' && 'data' in result && typeof result.data === 'string') {
            return 'data:image/png;base64,' + result.data
        }
    } catch {
        // 原生请求不可用时，继续用图片原地址加载。
    }
    return src
}

export function useViewerImage(resetView: () => void, resetModify: () => void) {
    const currentImg = shallowRef<Img>()
    const currentImgInfo = shallowRef<ViewerImage>()
    const canCors = shallowRef(false)
    const prev = computed(() => currentImg.value?.prev)
    const next = computed(() => currentImg.value?.next)
    const loading = computed(() => !currentImgInfo.value)
    let pending: HTMLImageElement | undefined
    let finish: ((data: string) => void) | undefined

    function close(result?: string) {
        if (pending) {
            pending.onload = pending.onerror = null
            pending.removeAttribute('src')
            pending = undefined
        }
        // 切换图片、取消或卸载时都要结束上一次编辑。
        finish?.(result ?? currentImg.value?.src ?? '')
        finish = undefined
        currentImg.value = undefined
        currentImgInfo.value = undefined
        resetView()
    }
    onScopeDispose(() => close())

    function load(target: Img, resolve?: (data: string) => void) {
        close()
        currentImg.value = toRaw(target)
        finish = resolve
        canCors.value = !backend.isWeb()
        const img = new Image()
        pending = img
        img.onerror = () => close()
        img.onload = () => {
            img.onload = img.onerror = null
            pending = undefined
            currentImgInfo.value = { width: img.width, height: img.height, dom: img, editMode: !!resolve }
            resetModify()
        }

        if (resolve) {
            img.src = target.src
            return
        }
        if (canCors.value) img.crossOrigin = 'anonymous'
        // 快速切换时，旧的异步请求不能覆盖新图片。
        void previewSource(target.src).then(src => {
            if (pending === img) img.src = src
        })
    }

    function open(img: Img) {
        load(img)
    }

    function openBySrc(img: Img, src: string) {
        open(toRaw(img).getBySrc(src) ?? new Img(src))
    }

    function editMode(dataurl: string) {
        return new Promise<string>(resolve => load(new Img(dataurl), resolve))
    }

    return { currentImg, currentImgInfo, canCors, loading, prev, next, open, openBySrc, editMode, close }
}

// 直接使用已解码的图片或编辑画布，复制和下载无需再次编码、加载图片。
export async function exportViewerImage(
    source: HTMLImageElement | HTMLCanvasElement | null | undefined,
    rotate: number,
): Promise<Blob | undefined> {
    if (!source) return
    const output = document.createElement('canvas')
    const ctx = output.getContext('2d')
    if (!ctx) return
    const swapped = rotate % 180 !== 0
    output.width = swapped ? source.height : source.width
    output.height = swapped ? source.width : source.height
    ctx.translate(output.width / 2, output.height / 2)
    ctx.rotate(rotate * Math.PI / 180)
    try {
        ctx.drawImage(source, -source.width / 2, -source.height / 2)
        return await new Promise<Blob | undefined>(resolve => output.toBlob(blob => resolve(blob ?? undefined)))
    } catch {
        // 跨域图片可能禁止导出。
        return undefined
    }
}
