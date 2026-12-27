import { computed, onBeforeUnmount, shallowRef, type Ref } from 'vue'
import { mousemoveMask } from '../function/input'

export type EditToolType = 'hand' | 'pen' | 'rect'
type PointerAction = (x: number, y: number) => void

interface ViewerMotion {
    modify: { x: number; y: number; scale: number; rotate: number }
    vw: Readonly<Ref<number>>
    vh: Readonly<Ref<number>>
    loading: Ref<boolean>
    dragging: Ref<boolean>
    currentImgInfo: Readonly<Ref<{ width: number; height: number } | undefined>>
    forceShowButton: Ref<boolean>
    currentTool: Ref<EditToolType>
    tools: Record<EditToolType, { down: PointerAction; move: PointerAction; up: PointerAction }>
    mouseMoveCheck: () => void
}

// 鼠标和单指触摸共享同一套绘图工具。
export function useViewerMotion(options: ViewerMotion) {
    const { modify, vw, vh, loading, dragging, currentImgInfo, forceShowButton, currentTool, tools, mouseMoveCheck } = options
    const zoomTimeout = shallowRef<ReturnType<typeof setTimeout> | undefined>()
    const scrollBarDrag = shallowRef<undefined | 'x' | 'y'>()
    // 双指缩放相关状态
    let touchResizeInfo: {
        initialDistance: number,
        initialScale: number,
        initialX: number,
        initialY: number,
        centerX: number,
        centerY: number
    } | undefined

    //#region == 滚动相关 ===============================================
    // 滚动条显示条件
    const showScrollbarX = computed(() => {
        if (!currentImgInfo.value || loading.value) return false
        if (modify.rotate % 180 === 0)
            // 图片宽度缩放后是否超出视口宽度
            return currentImgInfo.value.width * modify.scale > vw.value * 100
        else
            return currentImgInfo.value.height * modify.scale > vw.value * 100
    })
    const showScrollbarY = computed(() => {
        if (!currentImgInfo.value || loading.value) return false
        if (modify.rotate % 180 === 0)
            // 图片高度缩放后是否超出视口高度
            return currentImgInfo.value.height * modify.scale > vh.value * 100
        else
            // 图片高度缩放后是否超出视口高度
            return currentImgInfo.value.width * modify.scale > vh.value * 100
    })
    // 滑块位置信息
    const scrollbarThumbXStyle = computed(() => {
        if (!currentImgInfo.value || loading.value) return {'--thumb': 0, '--pos': 0}

        if (modify.rotate % 180 === 0) {
            const viewW = vw.value * 100
            const imgW = currentImgInfo.value.width * modify.scale
            const ratio = viewW / imgW
            // 计算滑块位置
            const head = imgW / 2 - modify.x - viewW / 2
            const pos = Math.max(0, Math.min(1 - ratio, head / imgW))
            return {'--thumb': ratio, '--pos': pos}
        }else {
            const viewW = vw.value * 100
            const imgH = currentImgInfo.value.height * modify.scale
            const ratio = viewW / imgH
            // 计算滑块位置
            const head = imgH / 2 - modify.x - viewW / 2
            const pos = Math.max(0, Math.min(1 - ratio, head / imgH))
            return {'--thumb': ratio, '--pos': pos}
        }
    })
    const scrollbarThumbYStyle = computed(() => {
        if (!currentImgInfo.value || loading.value) return {'--thumb': 0, '--pos': 0}

        if (modify.rotate === 0) {
            const viewH = vh.value * 100
            const imgH = currentImgInfo.value.height * modify.scale
            const ratio = viewH / imgH
            // 计算滑块位置
            const head =  imgH / 2 - modify.y - viewH / 2
            const pos = Math.max(0, Math.min(1 - ratio, head / imgH))
            return {'--thumb': ratio, '--pos': pos}
        }else {
            const viewH = vh.value * 100
            const imgW = currentImgInfo.value.width * modify.scale
            const ratio = viewH / imgW
            // 计算滑块位置
            const head =  imgW / 2 - modify.y - viewH / 2
            const pos = Math.max(0, Math.min(1 - ratio, head / imgW))
            return {'--thumb': ratio, '--pos': pos}
        }

    })
    /**
     * 滚动条滚动事件
     * @param axis 轴向
     * @param event 事件对象
     */
    function onScrollbarWheel(axis: 'x'|'y', event: WheelEvent) {
        if (axis === 'x') {
            // 横向滚动
            modify.x -= event.deltaY * 2
            // 限制范围
            const info = currentImgInfo.value
            if (!info) return
            if (modify.rotate % 180 === 0) {
                const maxOffset = (info.width * modify.scale - vw.value * 100) / 2
                modify.x = Math.max(-maxOffset, Math.min(modify.x, maxOffset))
            }
            else{
                const maxOffset = (info.height * modify.scale - vw.value * 100) / 2
                modify.x = Math.max(-maxOffset, Math.min(modify.x, maxOffset))
            }

        } else {
            // 纵向滚动
            modify.y -= event.deltaY * 2
            const info = currentImgInfo.value
            if (!info) return
            if (modify.rotate % 180 === 0) {
                const maxOffset = (info.height * modify.scale - vh.value * 100) / 2
                modify.y = Math.max(-maxOffset, Math.min(modify.y, maxOffset))
            }else {
                const maxOffset = (info.width * modify.scale - vh.value * 100) / 2
                modify.y = Math.max(-maxOffset, Math.min(modify.y, maxOffset))
            }
        }
    }
    /**
     * 滚动条拖拽事件
     * @param axis
     * @param event
     */
    function onScrollbarDrag(axis: 'x' | 'y', event: MouseEvent) {
        let lastPos: number
        scrollBarDrag.value = axis
        const updatePos = (event: MouseEvent) => {
            if (axis === 'x')
                lastPos = event.clientX
            else
                lastPos = event.clientY
        }
        updatePos(event)
        const getDeltaAndUpdate = (event: MouseEvent) => {
            let delta: number
            if (axis === 'x') {
                delta = event.clientX - lastPos
                lastPos = event.clientX
            }else {
                delta = event.clientY - lastPos
                lastPos = event.clientY
            }
            return delta
        }
        mousemoveMask((event: MouseEvent) => {
            const move = getDeltaAndUpdate(event)
            let imgWidth = 0
            let imgHeight = 0
            if (modify.rotate % 180 === 0) {
                imgWidth = currentImgInfo.value?.width || 0
                imgHeight = currentImgInfo.value?.height || 0
            } else {
                imgWidth = currentImgInfo.value?.height || 0
                imgHeight = currentImgInfo.value?.width || 0
            }
            if (axis === 'x') {
                // 横向滚动
                modify.x -= move * imgWidth * modify.scale / (vw.value * 100)
                // 限制范围
                const info = currentImgInfo.value
                if (!info) return true
                if (modify.rotate % 180 === 0) {
                    const maxOffset = (info.width * modify.scale - vw.value * 100) / 2
                    modify.x = Math.max(-maxOffset, Math.min(modify.x, maxOffset))
                }
                else{
                    const maxOffset = (info.height * modify.scale - vw.value * 100) / 2
                    modify.x = Math.max(-maxOffset, Math.min(modify.x, maxOffset))
                }
            } else {
                // 纵向滚动
                modify.y -= move * imgHeight * modify.scale / (vh.value * 100)
                const info = currentImgInfo.value
                if (!info) return true
                if (modify.rotate % 180 === 0) {
                    const maxOffset = (info.height * modify.scale - vh.value * 100) / 2
                    modify.y = Math.max(-maxOffset, Math.min(modify.y, maxOffset))
                }else {
                    const maxOffset = (info.width * modify.scale - vh.value * 100) / 2
                    modify.y = Math.max(-maxOffset, Math.min(modify.y, maxOffset))
                }
            }
            return true
        }, _ => scrollBarDrag.value = undefined)
    }
    //#endregion

    //#region == 图片事件监听 ============================================
    /**
     * 鼠标滚轮事件
     */
    function onWheel(event: WheelEvent) {
        // 触控板方位限制
        if (!event.deltaY) return
        if (Math.abs(event.deltaX / event.deltaY) > 0.5) return

        // 阻断事件传播
        handleEvent(event)

        // 滚动缩放标志
        if (zoomTimeout.value) clearTimeout(zoomTimeout.value)
        zoomTimeout.value = setTimeout(() => {
            zoomTimeout.value = undefined
        }, 100)

        // 缩放逻辑
        const prevScale = modify.scale
        let newScale = prevScale
        if (event.deltaY > 0)
            newScale *= 0.9
        else
            newScale /= 0.9

        // 移动位置变换
        const mouseX = event.clientX - (vw.value * 50 + modify.x)
        const mouseY = event.clientY - (vh.value * 50 + modify.y)
        const movX = mouseX * (1 - newScale / prevScale)
        const movY = mouseY * (1 - newScale / prevScale)
        modify.x += movX
        modify.y += movY
        modify.scale = newScale
    }
    let mouseDownTime = 0
    function onMouseDown(event: MouseEvent) {
        handleEvent(event)
        mouseDownTime = Date.now()
        dragging.value = true

        tools[currentTool.value].down(event.clientX, event.clientY)
    }
    function onMouseMove(event: MouseEvent) {
        handleEvent(event)
        mouseMoveCheck()

        tools[currentTool.value].move(event.clientX, event.clientY)

    }
    function onMouseUp(event: MouseEvent) {
        handleEvent(event)
        dragging.value = false

        tools[currentTool.value].up(event.clientX, event.clientY)
    }
    function onClick(event: Event) {
        handleEvent(event)
        if (Date.now() -  mouseDownTime > 200) return

        forceShowButton.value = !forceShowButton.value
    }
    function onMouseout(event: MouseEvent) {
        onMouseUp(event)
    }

    let onImgTouchFlag = false
    function onImgTouchStart(event: TouchEvent) {
        if (event.touches.length !== 1) return
        dragging.value = true

        mouseDownTime = Date.now()

        handleEvent(event)
        onImgTouchFlag = true
        const touch = event.touches[0]
        tools[currentTool.value].down(touch.clientX, touch.clientY)
    }
    function onImgTouchMove(event: TouchEvent) {
        if (event.touches.length !== 1) return
        handleEvent(event)
        const touch = event.touches[0]
        tools[currentTool.value].move(touch.clientX, touch.clientY)
    }
    function onImgTouchEnd(event: TouchEvent) {
        if (!onImgTouchFlag) return
        handleEvent(event)
        onImgTouchFlag = false
        dragging.value = false

        // 点击判定
        onClick(event)

        // 抬手时 touches 通常为空，使用实际结束坐标，避免笔画跳到左上角。
        const touch = event.changedTouches[0]
        if (touch) tools[currentTool.value].up(touch.clientX, touch.clientY)
    }

    let onGlobalTouch = false
    function onGlobalTouchStart(event: TouchEvent) {
        if (event.touches.length !== 2) return
        handleEvent(event)
        onGlobalTouch = true
        touchResizeStart(event.touches[0], event.touches[1])
    }
    function onGlobalTouchMove(event: TouchEvent) {
        if (event.touches.length !== 2) return
        handleEvent(event)
        touchResizeKeep(event.touches[0], event.touches[1])
    }
    function onGlobalTouchEnd(event: TouchEvent) {
        if (!onGlobalTouch) return
        handleEvent(event)
        onGlobalTouch = false
        touchResizeInfo = undefined
    }

    function touchResizeStart(point1: Touch, point2: Touch) {
        // 计算两指间的初始距离
        const distance = getTouchDistance(point1, point2)
        // 计算两指中心点
        const centerX = (point1.clientX + point2.clientX) / 2
        const centerY = (point1.clientY + point2.clientY) / 2

        touchResizeInfo = {
            initialDistance: distance,
            initialScale: modify.scale,
            initialX: modify.x,
            initialY: modify.y,
            centerX,
            centerY
        }
    }
    function touchResizeKeep(point1: Touch, point2: Touch) {
        if (!touchResizeInfo) return

        // 计算当前两指间距离
        const currentDistance = getTouchDistance(point1, point2)
        // 计算缩放比例
        const scaleChange = currentDistance / touchResizeInfo.initialDistance
        let newScale = touchResizeInfo.initialScale * scaleChange

        // 限制缩放范围（0.1倍到10倍）
        newScale = Math.max(0.1, Math.min(newScale, 10))

        // 计算当前两指中心点
        const centerX = (point1.clientX + point2.clientX) / 2
        const centerY = (point1.clientY + point2.clientY) / 2

        // 计算中心点相对于图片中心的偏移
        const viewCenterX = vw.value * 50
        const viewCenterY = vh.value * 50

        // 计算缩放中心相对于视口中心的偏移
        const scaleOffsetX = centerX - viewCenterX
        const scaleOffsetY = centerY - viewCenterY

        // 根据缩放比例调整位置，确保缩放中心保持不变
        const scaleRatio = newScale / touchResizeInfo.initialScale
        const newX = touchResizeInfo.initialX - scaleOffsetX * (scaleRatio - 1)
        const newY = touchResizeInfo.initialY - scaleOffsetY * (scaleRatio - 1)

        // 应用缩放和位移
        modify.scale = newScale
        modify.x = newX
        modify.y = newY
    }
    /**
     * 计算两个触摸点之间的距离
     */
    function getTouchDistance(point1: Touch, point2: Touch): number {
        const dx = point1.clientX - point2.clientX
        const dy = point1.clientY - point2.clientY
        return Math.sqrt(dx * dx + dy * dy)
    }
    //#endregion
    function handleEvent(event: Event) {
        event.stopPropagation()
        event.preventDefault()
    }

    onBeforeUnmount(() => clearTimeout(zoomTimeout.value))
    return {
        zoomTimeout, scrollBarDrag, showScrollbarX, showScrollbarY,
        scrollbarThumbXStyle, scrollbarThumbYStyle, onScrollbarWheel, onScrollbarDrag,
        onWheel, onMouseDown, onMouseMove, onMouseUp, onClick, onMouseout,
        onImgTouchStart, onImgTouchMove, onImgTouchEnd,
        onGlobalTouchStart, onGlobalTouchMove, onGlobalTouchEnd,
    }
}
