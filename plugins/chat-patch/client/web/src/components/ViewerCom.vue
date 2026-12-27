<template>
    <Teleport to="body">
        <Transition name="global-session-search-bar">
            <div v-if="currentImg" v-esc="escClose"
                v-move="moveOptions"
                class="mask-background"
                @click="closeClick"
                @v-move-left="nextImg"
                @v-move-right="prevImg"
                @mousemove="mouseMoveCheck">
                <!-- 工具扩展设置 -->
                <TransitionGroup class="viewer-bar viewer-tool-config-bar"
                    name="viewer-tool-config" tag="div"
                    :class="{ dragging: dragging }">
                    <!-- 颜色 -->
                    <template v-if="currentTool !== 'hand'">
                        <div v-for="(color, key) in colorMap"
                            :key="key"
                            class="color"
                            :style="{'--color': color}"
                            :class="{'active': currentColor === key}"
                            @click.stop="selectColor(key)" />
                    </template>
                    <!-- 线条粗细 -->
                    <template v-if="currentTool !== 'hand'">
                        <hr>
                        <div v-for="size in lineWidthList"
                            :key="size"
                            class="line-width"
                            :class="{'active': currentLineWidth === size}"
                            @click.stop="selectLineWidth(size)">
                            <div :style="{'--line-width': size + 'px'}" />
                        </div>
                    </template>
                    <!-- 是否填充 -->
                    <template v-if="currentTool === 'rect'">
                        <hr>
                        <font-awesome-icon
                            class="rect-is-fill"
                            :icon="[toolConfig.rect.fill ? 'fas' : 'far', 'square']"
                            @click.stop="toolConfig.rect.fill = !toolConfig.rect.fill" />
                    </template>
                </TransitionGroup>
                <!-- 按钮栏 -->
                <div>
                    <Transition name="viewer-button" mode="out-in">
                        <!-- 普通栏 -->
                        <div v-if="!edit"
                            key="1"
                            class="viewer-bar viewer-button-bar"
                            :class="{
                                'force-show': forceShowButton || moveTimeout,
                                dragging: dragging,
                            }">
                            <font-awesome-icon v-hide="!prev"
                                :icon="['fas', 'angle-left']"
                                @click.stop="prevImg" />
                            <font-awesome-icon :icon="['fas', 'share']" style="transform: rotateY(180deg);"
                                @click.stop="rotate(-90)" />
                            <hr>
                            <font-awesome-icon v-if="canCors" :icon="['fas', 'pen-to-square']"
                                @click.stop="editImg" />
                            <font-awesome-icon :icon="['fas', 'undo']"
                                @click.stop="resetModify" />
                            <font-awesome-icon :icon="['fas', 'download']"
                                @click.stop="download" />
                            <font-awesome-icon v-if="canCors" :icon="['fas', 'clipboard']"
                                @click.stop="copy" />
                            <hr>
                            <font-awesome-icon :icon="['fas', 'share']"
                                @click.stop="rotate(90)" />
                            <font-awesome-icon v-hide="!next"
                                :icon="['fas', 'angle-right']"
                                @click.stop="nextImg" />
                        </div>
                        <!-- 编辑栏 -->
                        <div v-else
                            key="2"
                            :class="{dragging: dragging}"
                            class="viewer-bar viewer-button-bar force-show">
                            <font-awesome-icon :icon="['fas', 'hand']"
                                :class="{ active: currentTool === 'hand' }"
                                @click.stop="switchTool('hand')" />
                            <font-awesome-icon :icon="['fas', 'pencil']"
                                :class="{ active: currentTool === 'pen' }"
                                @click.stop="switchTool('pen')" />
                            <font-awesome-icon :icon="['fas', 'object-group']"
                                :class="{ active: currentTool === 'rect' }"
                                @click.stop="switchTool('rect')" />
                            <hr>
                            <font-awesome-icon :icon="['fas', 'share']" style="transform: rotateY(180deg);"
                                @click.stop="rotate(-90)" />
                            <font-awesome-icon :icon="['fas', 'share']"
                                @click.stop="rotate(90)" />
                            <hr>
                            <font-awesome-icon :icon="['fas', 'undo']"
                                @click.stop="editUndo" />
                            <hr>
                            <font-awesome-icon :icon="['fas', 'download']"
                                @click.stop="downloadCanvas" />
                            <font-awesome-icon :icon="['fas', 'clipboard']"
                                @click.stop="copy" />
                            <hr>
                            <font-awesome-icon :icon="['fas', 'xmark']"
                                @click.stop="editExit" />
                            <font-awesome-icon v-if="currentImgInfo?.editMode" :icon="['fas', 'check']"
                                @click.stop="editFinish" />
                        </div>
                    </Transition>
                </div>
                <Transition mode="out-in"
                    :name="`viewer-change-img-${changeViewerCssName}`">
                    <div :key="currentImg?.src">
                        <div v-if="loading" class="viewer loading cursor-exit">
                            <font-awesome-icon :icon="['fas', 'spinner']" />
                        </div>
                        <div v-else
                            :class="{
                                'viewer-img': true,
                                'grab': mouseMoveInfo,
                                'zooming': zoomTimeout,
                                'cursor-not-allowed': edit,
                                'cursor-exit': !edit,
                            }"
                            @touchstart="onGlobalTouchStart"
                            @touchmove="onGlobalTouchMove"
                            @touchend="onGlobalTouchEnd">
                            <!-- 水平滚动条 -->
                            <div v-hide="!showScrollbarX" class="scrollbar x"
                                :class="{ 'dragging': scrollBarDrag === 'x' }"
                                @wheel.stop.prevent="onScrollbarWheel('x', $event)"
                                @mousedown="onScrollbarDrag('x', $event)">
                                <div class="scrollbar-thumb" :style="scrollbarThumbXStyle" />
                            </div>
                            <!-- 垂直滚动条 -->
                            <div v-hide="!showScrollbarY" class="scrollbar y"
                                :class="{ 'dragging': scrollBarDrag === 'y' }"
                                @wheel.stop.prevent="onScrollbarWheel('y', $event)"
                                @mousedown.stop.prevent="onScrollbarDrag('y', $event)">
                                <div class="scrollbar-thumb" :style="scrollbarThumbYStyle" />
                            </div>
                            <img v-show="!edit"
                                :key="currentImg?.src"
                                :class="getImgCursorClassByTool()"
                                :src="currentImg?.src"
                                :style="viewerTransformStyle"
                                alt=""
                                @wheel="onWheel"
                                @click.stop.prevent="onClick"
                                @mousedown="onMouseDown"
                                @mousemove="onMouseMove"
                                @mouseup="onMouseUp"
                                @touchstart="onImgTouchStart"
                                @touchmove="onImgTouchMove"
                                @touchend="onImgTouchEnd"
                                @mouseleave="mouseMoveInfo=undefined">
                            <canvas v-show="edit" ref="canvas"
                                :class="getImgCursorClassByTool()"
                                :style="viewerTransformStyle"
                                @wheel="onWheel"
                                @click.stop="onClick"
                                @mousedown.stop.prevent="onMouseDown"
                                @mousemove.stop.prevent="onMouseMove"
                                @mouseup.stop.prevent="onMouseUp"
                                @mouseout.stop="onMouseout"
                                @touchstart="onImgTouchStart"
                                @touchmove="onImgTouchMove"
                                @touchend="onImgTouchEnd"
                                @mouseleave="mouseMoveInfo=undefined;" />
                        </div>
                    </div>
                </Transition>
            </div>
        </Transition>
    </Teleport>
</template>

<script setup lang="ts">
import { PopInfo, PopType } from '../function/base'
import { useViewerMotion } from './useViewerMotion'
import { colorMap, lineWidthList, useViewerDrawing } from './useViewerDrawing'
import { useViewerImage, exportViewerImage } from './useViewerImage'
import { copyToClipboard } from '../function/utils/systemUtil'
import {
	downloadFile,
    vEsc,
    vHide,
    vMove,
    VMoveOptions,
    useKeyboard,
    useViewportUnits
} from '../function/utils/appUtil'
import { i18n } from '../main'
import {
    computed,
    onScopeDispose,
    shallowReactive,
    shallowRef,
    watch,
    useTemplateRef,
} from 'vue'
import { useUIStore } from '../state/ui'

const uiStore = useUIStore()

const modify = shallowReactive({
    rotate: 0,
    scale: 1,
    x: 0,
    y: 0,
})
const { vw, vh } = useViewportUnits()

const canvas = useTemplateRef('canvas')
const {
    currentImg, currentImgInfo, loading, canCors, prev, next,
    open, openBySrc, editMode, close,
} = useViewerImage(resetView, resetModify)
const viewerTransformStyle = computed(() => ({
    '--x': modify.x + 'px',
    '--y': modify.y + 'px',
    '--rotate': modify.rotate + 'deg',
    '--scale': modify.scale,
    '--width': currentImgInfo.value?.width + 'px',
    '--height': currentImgInfo.value?.height + 'px',
}))
const edit = shallowRef(false)
const dragging = shallowRef(false)
const mouseMoveInfo = shallowRef<{
    x: number,
    y: number,
    modifyX: number,
    modifyY: number
} | undefined>(undefined)
const moveTimeout = shallowRef<ReturnType<typeof setTimeout> | undefined>()
const changeViewerCssName = shallowRef('next')

const forceShowButton = shallowRef(false)

const {
    currentTool, currentColor, currentLineWidth, toolConfig, drawingTools,
    switchTool, selectColor, selectLineWidth, editUndo, resetDrawing,
} = useViewerDrawing(canvas, getPos)

const $t = i18n.global.t

// 通过模板引用等待画布挂载，兼容切图过渡动画。
watch([canvas, currentImgInfo], ([element, info]) => {
    if (element && info?.editMode && !edit.value) editImg()
}, { flush: 'post' })

function resetView() {
    clearTimeout(moveTimeout.value)
    moveTimeout.value = undefined
    mouseMoveInfo.value = undefined
    dragging.value = false
    forceShowButton.value = false
    edit.value = false
    resetDrawing()
}

/**
 * 重置变形参数
 */
function resetModify() {
    modify.rotate = 0
    autoFit()
}
/**
 * 自动匹配大小
 */
function autoFit() {
    const info = currentImgInfo.value
    if (!info) return
    // 长图
    if (info.height / info.width > 2.5) {
        modify.scale = Math.min(vh.value * 100 / 2, info.width, vw.value * 90) / info.width
        modify.x = 0
        modify.y = info.height * modify.scale / 2 - vh.value * 50
    }
    // 正常图片
    else {
        stdFit()
    }
}
/**
 * 标准化大小
 */
function stdFit() {
    const info = currentImgInfo.value
    if (!info) return
    modify.scale = 1
    modify.x = 0
    modify.y = 0
    let scale: number
    if (modify.rotate % 180 === 0) {
        const scaleX = vw.value * 100 / (info.width * 1.2)
        const scaleY = vh.value * 100 / (info.height * 1.2)
        scale = Math.min(scaleX, scaleY)
    }else {
        const scaleX = vw.value * 100 / (info.height * 1.2)
        const scaleY = vh.value * 100 / (info.width * 1.2)
        scale = Math.min(scaleX, scaleY)
    }
    if (scale < 1)
        modify.scale = scale
}
function closeClick() {
    // 太容易误触了,干脆编辑模式禁止通过这样退出吧
    if(edit.value) return
    close()
}
function escClose() {
    if(edit.value) editExit()
    else close()
}
//#region == 顶部按钮 ===============================================
/**
 * 下一张图片
 */
function nextImg() {
    if (!next.value) return
    changeViewerCssName.value = 'next'
    open(next.value)
}
/**
 * 上一张图片
 */
function prevImg() {
    if (!prev.value) return
    changeViewerCssName.value = 'prev'
    open(prev.value)
}
/**
 * 下载图片
 */
function download() {
    if (canCors.value) return downloadCanvas()
    if (currentImg.value) downloadFile(currentImg.value.src, 'img.png', () => undefined, () => undefined)
}
/**
 * 复制图片
 */
async function copy() {
    const blob = await getBlob()
    if (!disposed) await copyBlob(blob)
}
/**
 * 设置旋转角度
 * @param deg 角度
 */
function rotate(deg: number) {
    const oldRotate = modify.rotate
    modify.rotate = oldRotate + deg
    stdFit()
}

/**
 * 编辑图片
 */
function editImg() {
    if (!currentImgInfo.value) return
    const ctx = canvas.value?.getContext('2d')
    if (!ctx) return

    edit.value = true
    ctx.canvas.width = currentImgInfo.value.width
    ctx.canvas.height = currentImgInfo.value.height
    ctx.drawImage(currentImgInfo.value.dom, 0, 0)

    switchTool('pen')
}
//#endregion

//#region == 编辑按钮 ===============================================
/**
 * 下载
 */
const downloads = new Set<() => void>()
let disposed = false
onScopeDispose(() => {
    disposed = true
    for (const release of downloads) release()
})
async function downloadCanvas() {
    const data = await getBlob()
    if (disposed) return
    if (!data) {
        new PopInfo().add(PopType.ERR, $t('下载失败'))
        return
    }
    const url = URL.createObjectURL(data)
    let cleanup: (() => void) | undefined
    const release = () => {
        if (!downloads.delete(release)) return
        URL.revokeObjectURL(url)
        cleanup?.()
    }
    downloads.add(release)
    try {
        cleanup = downloadFile(url, 'img.png', () => undefined, () => undefined, release)
    } catch {
        release()
        new PopInfo().add(PopType.ERR, $t('下载失败'))
    }
}
/**
 * 退出编辑
 */
function editExit() {
    edit.value = false
    resetDrawing()

    // 如果是编辑模式打开的图片，返回结果
    if (currentImgInfo.value?.editMode) close()
}
/**
 * 接受编辑结果
 */
function editFinish() {
    edit.value = false
    resetDrawing()

    // 如果是编辑模式打开的图片，返回结果
    if (currentImgInfo.value?.editMode) close(canvas.value?.toDataURL('image/png'))
}
//#endregion

const {
    zoomTimeout, scrollBarDrag, showScrollbarX, showScrollbarY,
    scrollbarThumbXStyle, scrollbarThumbYStyle, onScrollbarWheel, onScrollbarDrag,
    onWheel, onMouseDown, onMouseMove, onMouseUp, onClick, onMouseout,
    onImgTouchStart, onImgTouchMove, onImgTouchEnd,
    onGlobalTouchStart, onGlobalTouchMove, onGlobalTouchEnd,
} = useViewerMotion({
    modify, vw, vh, loading, dragging, currentImgInfo, forceShowButton, currentTool, mouseMoveCheck,
    tools: {
        hand: { down: handMouseDown, move: handMouseMove, up: handMouseUp },
        ...drawingTools,
    },
})

function handMouseDown(x: number, y: number) {
    mouseMoveInfo.value = { x, y, modifyX: modify.x, modifyY: modify.y }
}
function handMouseMove(x: number, y: number) {
    if (!mouseMoveInfo.value) return

    const dx = x - mouseMoveInfo.value.x
    const dy = y - mouseMoveInfo.value.y
    modify.x = mouseMoveInfo.value.modifyX + dx
    modify.y = mouseMoveInfo.value.modifyY + dy
}
function handMouseUp(_x: number, _y: number) {
    if (!mouseMoveInfo.value) return
    mouseMoveInfo.value = undefined
}

//#region == 滑动监听 ===============================================
const moveOptions: VMoveOptions<HTMLDivElement> = {
    leftLimit: {
        value: 999,
        type: 'px'
    },
    rightLimit: {
        value: 999,
        type: 'px'
    },
    speedCondition: {
        minMove: {
            value: 0.5 * uiStore.inch,
            type: 'px',
        },
        minSpeed: 5 * uiStore.inch,
    },
    moveCondition: {
        minMove: {
            value: 33,
            type: '%',
        }
    },
}

//#endregion

//#region == 按键监听 ===============================================
useKeyboard('ArrowLeft', 'a', ()=>{
    if (!currentImg.value) return
    if (!prev.value) return
    prevImg()
    return true
})
useKeyboard('ArrowRight', 'd', ()=>{
    if (!currentImg.value) return
    if (!next.value) return
    nextImg()
    return true
})
useKeyboard('ArrowUp', 'w', ()=>{
    if (!currentImg.value) return
    if (loading.value) return
    modify.scale /= 0.9
    return true
})
useKeyboard('ArrowDown', 's', ()=>{
    if (!currentImg.value) return
    if (loading.value) return
    modify.scale *= 0.9
    return true
})
useKeyboard('q', ()=>{
    if (!currentImg.value) return
    if (loading.value) return
    rotate(-90)
    return true
})
useKeyboard('e', ()=>{
    if (!currentImg.value) return
    if (loading.value) return
    rotate(90)
    return true
})
useKeyboard('r', ()=>{
    if (!currentImg.value) return
    if (loading.value) return
    resetModify()
    return true
})
useKeyboard('1', ()=>{
    if (!currentImg.value) return
    if (!edit.value) return
    switchTool('hand')
    return true
})
useKeyboard('2', ()=>{
    if (!currentImg.value) return
    if (!edit.value) return
    switchTool('pen')
    return true
})
useKeyboard('3', ()=>{
    if (!currentImg.value) return
    if (!edit.value) return
    switchTool('rect')
    return true
})
useKeyboard('ctrl+z', ()=>{
    if (!currentImg.value) return
    if (!edit.value) return
    editUndo()
    return true
})
useKeyboard('ctrl+c', ()=>{
    if (!currentImg.value) return
    copy()
    return true
})
useKeyboard('ctrl+s', ()=>{
    if (!currentImg.value) return
    if (edit.value) downloadCanvas()
    else download()
    return true
})
//#endregion

function getImgCursorClassByTool(): string {
    if (mouseMoveInfo.value) return 'cursor-grabbing'
    switch (currentTool.value) {
        case 'hand': return 'cursor-grab'
        case 'pen': return 'cursor-pen'
        case 'rect': return 'cursor-crosshair'
        default: return ''
    }
}

/**
 * 将dataUrl复制到剪贴板
 * @param dataUrl
 */
async function copyBlob(blob?: Blob) {
    if (!blob) {
        new PopInfo().add(PopType.ERR, $t('复制失败'))
        return
    }
    await copyToClipboard([
        new window.ClipboardItem({ 'image/png': blob })
    ])
    new PopInfo().add(PopType.INFO, $t('复制成功'))
}

function getBlob() {
    const source = edit.value ? canvas.value : currentImgInfo.value?.dom
    return exportViewerImage(source, modify.rotate)
}

/**
 * 将屏幕坐标转化为图片上的坐标
 * @param x
 * @param y
 */
function getPos(x: number, y: number): {x: number, y: number} {
    if (!currentImgInfo.value) return { x: 0, y: 0 }
    const viewW = vw.value * 100
    const viewH = vh.value * 100
    const imgW = currentImgInfo.value.width
    const imgH = currentImgInfo.value.height
    let imgHWithScaleRotate: number
    let imgWWithScaleRotate: number
    if (modify.rotate % 180 === 0) {
        imgWWithScaleRotate = imgW * modify.scale
        imgHWithScaleRotate = imgH * modify.scale
    } else {
        imgWWithScaleRotate = imgH * modify.scale
        imgHWithScaleRotate = imgW * modify.scale
    }
    const currentWinCenterX = imgWWithScaleRotate / 2 - modify.x
    const currentWinCenterY = imgHWithScaleRotate / 2 - modify.y
    const currentMousePosX = currentWinCenterX - viewW / 2 + x
    const currentMousePosY = currentWinCenterY - viewH / 2 + y
    const posWithRotateX = currentMousePosX / modify.scale
    const posWithRotateY = currentMousePosY / modify.scale
    switch (modify.rotate % 360) {
        case 0:
            return { x: posWithRotateX, y: posWithRotateY }
        case -270:
        case 90:
            return { x: posWithRotateY, y: imgH-posWithRotateX }
        case -180:
        case 180:
            return { x: imgW-posWithRotateX, y: imgH-posWithRotateY }
        case -90:
        case 270:
            return { x: imgW-posWithRotateY, y: posWithRotateX }
        default:
            throw new Error('Invalid rotation angle')
    }
}

function mouseMoveCheck() {
    clearTimeout(moveTimeout.value)
    moveTimeout.value = setTimeout(() => {
        moveTimeout.value = undefined
    }, 100)
}

defineExpose({
    open,
    openBySrc,
    edit: editMode,
})
</script>
