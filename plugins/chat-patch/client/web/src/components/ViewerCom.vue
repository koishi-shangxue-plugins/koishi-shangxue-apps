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
                                @click.stop="editCopy" />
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
import { useViewerMotion, type EditToolType } from './useViewerMotion'
import { Img } from '../function/model/img'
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
    onBeforeUnmount,
    shallowReactive,
    shallowRef,
    toRaw,
    useTemplateRef,
} from 'vue'
import { backend } from '../runtime/backend'
import { useUIStore } from '../state/ui'

const uiStore = useUIStore()


const colorMap = {
    'red': '#F0534C',
    'yellow': '#FDC700',
    'green': '#04C160',
    'blue': '#0EAFFF',
    'purple': '#6566F4',
    'black': '#000000',
    'white': '#ffffff',
}
const lineWidthList = [3, 5, 10, 15, 20]

type Color = keyof typeof colorMap

const currentImg = shallowRef<Img | undefined>()
const modify = shallowReactive({
    rotate: 0,
    scale: 1,
    x: 0,
    y: 0,
})
const { vw, vh } = useViewportUnits()

const canvas = useTemplateRef('canvas')
const prev = computed(() => currentImg.value?.prev)
const next = computed(() => currentImg.value?.next)
const currentColor = computed(() => toolConfig[currentTool.value].color)
const currentLineWidth = computed(() => toolConfig[currentTool.value].width)
const viewerTransformStyle = computed(() => ({
    '--x': modify.x + 'px',
    '--y': modify.y + 'px',
    '--rotate': modify.rotate + 'deg',
    '--scale': modify.scale,
    '--width': currentImgInfo.value?.width + 'px',
    '--height': currentImgInfo.value?.height + 'px',
}))
const loading = shallowRef(true)
const edit = shallowRef(false)
const dragging = shallowRef(false)
const currentImgInfo = shallowRef<{
    width: number,                          // 图片实际宽度
    height: number,                         // 图片实际高度
    dom: HTMLImageElement,                  // 图片原始dom
    editMode: false,                        // 是否为编辑模式
} | {
    width: number,                          // 图片实际宽度
    height: number,                         // 图片实际高度
    dom: HTMLImageElement,                  // 图片原始dom
    editMode: true,                         // 是否为编辑模式
    editPromise: (data: string) => void,    // 编辑完成回调
        } | undefined>(undefined)
const mouseMoveInfo = shallowRef<{
    x: number,
    y: number,
    modifyX: number,
    modifyY: number
} | undefined>(undefined)
const moveTimeout = shallowRef<ReturnType<typeof setTimeout> | undefined>()
const changeViewerCssName = shallowRef('next')

const forceShowButton = shallowRef(false)

let canCors: boolean = false
const corsTimer = setTimeout(()=>{
    canCors = !backend.isWeb()
}, 10)

const currentTool = shallowRef<EditToolType>('hand')
const toolConfig = {
    pen: shallowReactive({
        color: 'red',
        width: 5,
    }),
    rect: shallowReactive({
        color: 'red',
        fill: false,
        width: 5,
    }),
}

const $t = i18n.global.t

//#region == 公开函数 ===============================================
/**
 * 打开一张图片预览
 * @param img 图片节点
 */
function open(img: Img) {
    currentImg.value = toRaw(img)
    init()
}

function openBySrc(img: Img, src: string) {
    currentImg.value = toRaw(img)
    const target = currentImg.value.getBySrc(src)
    if (!target) {
        currentImg.value = new Img(src)
        init()
        return
    }
    currentImg.value = toRaw(target)
    init()
}

/**
 * 编辑一张图片
 * @param dataurl 图片url
 * @returns 编辑完成后的dataurl
 */
let cancelEdit: (() => void) | undefined
let editTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => {
    clearTimeout(corsTimer)
    clearTimeout(moveTimeout.value)
    cancelEdit?.()
    currentImg.value = undefined
})

async function editMode(dataurl: string): Promise<string> {
    cancelEdit?.()
    let r!: (dataurl: string) => void
    const promise = new Promise<string>(resolve => {
        r = resolve
    })
    currentImg.value = new Img(dataurl)

    const img = new Image()
    // 先等图片就绪，避免编辑器以零尺寸启动。
    cancelEdit = () => {
        clearTimeout(editTimer)
        img.onload = null
        img.onerror = null
        cancelEdit = undefined
        r(dataurl)
    }
    img.onerror = () => {
        cancelEdit?.()
        close()
    }
    img.onload = () => {
        currentImgInfo.value = {
            width: img.width,
            height: img.height,
            dom: img,
            editMode: true,
            editPromise: r,
        }
        mouseMoveInfo.value = undefined
        loading.value = false
        resetModify()
        editTimer = setTimeout(editImg, 0)
    }
    img.src = dataurl
    return promise
}
//#endregion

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
/**
 * 初始化参数
 */
function init() {
    if (!currentImg.value) return
    cancelEdit?.()
    const img = new Image()
    const target = currentImg.value
    const loadFinish = () => {
        if (currentImg.value !== target) return
        loading.value = false
        currentImgInfo.value = {
            width: img.width,
            height: img.height,
            dom: img,
            editMode: false,
        }

        resetModify()
    }
    if (canCors)
        img.crossOrigin = 'anonymous'

    if(backend.type === 'capacitor' && backend.function && 'plugins' in backend.function && 'CapacitorHttp' in backend.function.plugins) {
        const capacitorHttp = backend.function.plugins.CapacitorHttp
        capacitorHttp.get({
            url: currentImg.value.src,
            responseType: 'blob',
        }).then((r: any) => {
            img.src = 'data:image/png;base64,' + r.data
        }).catch(() => {
            img.src = currentImg.value?.src || ''
        })
    } else {
        img.src = currentImg.value.src
    }

    img.onload = loadFinish
    loading.value = true
    mouseMoveInfo.value = undefined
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
function close() {
    if (edit.value) editExit()
    cancelEdit?.()
    currentImg.value = undefined
    forceShowButton.value = false
}
//#region == 顶部按钮 ===============================================
/**
 * 下一张图片
 */
function nextImg() {
    if (!next.value) return
    changeViewerCssName.value = 'next'
    currentImg.value = currentImg.value?.next
    init()
}
/**
 * 上一张图片
 */
function prevImg() {
    if (!prev.value) return
    changeViewerCssName.value = 'prev'
    currentImg.value = currentImg.value?.prev
    init()
}
/**
 * 下载图片
 */
async function download() {
    if (canCors) {
        const data = await getBlob()
        if (!data) {
            new PopInfo().add(PopType.ERR, $t('下载失败'))
            return
        }
        downloadFile(URL.createObjectURL(data), 'img.png', () => undefined, () => undefined)
    }else {
        if (!currentImg.value) return
        downloadFile(currentImg.value.src, 'img.png', () => undefined, () => undefined)
    }
}
/**
 * 复制图片
 */
async function copy() {
    const blob = await getBlob()
    await copyBlob(blob)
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

    canvas.value!.width = currentImgInfo.value.width
    canvas.value!.height = currentImgInfo.value.height
    ctx.drawImage(currentImgInfo.value?.dom, 0, 0)

    switchTool('pen')
}
//#endregion

//#region == 编辑按钮 ===============================================
let editHistory: ImageData[] = []
/**
 * 颜色选择
 * @param color 颜色
 */
function selectColor(color: Color) {
    if (currentTool.value === 'hand') return
    toolConfig[currentTool.value].color = color
}

/**
 * 选择线条宽度
 * @param width 宽度
 */
function selectLineWidth(width: number) {
    if (currentTool.value === 'hand') return
    toolConfig[currentTool.value].width = width
}
/**
 * 切换编辑工具
 * @param tool
 */
function switchTool(tool: EditToolType) {
    currentTool.value = tool
}
/**
 * 撤销
 */
function editUndo() {
    const ctx = canvas.value?.getContext('2d')
    if (!ctx || editHistory.length === 0) return
    const last = editHistory.pop()
    if (last) ctx.putImageData(last, 0, 0)
}
/**
 * 下载
 */
async function downloadCanvas() {
    const data = await getBlob()
    if (!data) {
        new PopInfo().add(PopType.ERR, $t('下载失败'))
        return
    }
    downloadFile(URL.createObjectURL(data), 'img.png', () => undefined, () => undefined)
}
/**
 * 退出编辑
 */
function editExit() {
    edit.value = false
    currentTool.value = 'hand'
    editHistory = []

    // 如果是编辑模式打开的图片，返回结果
    const info = currentImgInfo.value
    if (info?.editMode) {
        const src = currentImg.value?.src ?? ''
        info.editPromise(src)
        close()
    }
}
/**
 * 接受编辑结果
 */
function editFinish() {
    edit.value = false
    currentTool.value = 'hand'
    editHistory = []

    // 如果是编辑模式打开的图片，返回结果
    if (currentImgInfo.value?.editMode) {
        const dataurl = canvas.value!.toDataURL('image/png')
        currentImgInfo.value.editPromise(dataurl)
        close()
    }
}
/**
 * 复制编辑结果
 */
async function editCopy() {
    // 复制到剪切板
    const blob = await getBlob()
    await copyBlob(blob)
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
        pen: { down: penMouseDown, move: penMouseMove, up: penMouseUp },
        rect: { down: rectMouseDown, move: rectMouseMove, up: rectMouseUp },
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

let penLastPoint: {x: number, y: number} | undefined

function penMouseDown(x: number, y: number) {
    const ctx = canvas.value?.getContext('2d')
    if (!ctx) return

    saveEditHistory()
    const point = getPos(x, y)

    // 结尾有圆，开头再补一个圆，好看
    ctx.fillStyle = currentColor.value
    ctx.strokeStyle = currentColor.value
    ctx.lineWidth = currentLineWidth.value
    ctx.beginPath()
    ctx.arc(point.x, point.y, currentLineWidth.value / 2, 0, Math.PI * 2)
    ctx.fill()
    penLastPoint = point
}
function penMouseMove(x: number, y: number) {
    if (!penLastPoint) return
    const ctx = canvas.value?.getContext('2d')
    if (!ctx) return
    const point = getPos(x, y)
    ctx.beginPath()
    ctx.moveTo(penLastPoint.x, penLastPoint.y)
    ctx.lineTo(point.x, point.y)
    ctx.stroke()
    // 末端整个圆，防止连接处出现裂缝
    ctx.beginPath()
    ctx.arc(point.x, point.y, currentLineWidth.value / 2, 0, Math.PI * 2)
    ctx.fill()
    penLastPoint = point
}
function penMouseUp(x: number, y: number) {
    if (!penLastPoint) return
    const ctx = canvas.value?.getContext('2d')
    if (!ctx) return
    const point = getPos(x, y)
    ctx.beginPath()
    ctx.moveTo(penLastPoint.x, penLastPoint.y)
    ctx.lineTo(point.x, point.y)
    ctx.stroke()
    // 末端整个圆，防止连接处出现裂缝
    ctx.beginPath()
    ctx.arc(point.x, point.y, currentLineWidth.value / 2, 0, Math.PI * 2)
    ctx.fill()
    penLastPoint = undefined
}

let rectStartPoint: {x: number, y: number} | undefined
function rectMouseDown(x: number, y: number) {
    const ctx = canvas.value?.getContext('2d')
    if (!ctx) return
    saveEditHistory()
    ctx.lineWidth = currentLineWidth.value
    ctx.fillStyle = currentColor.value
    ctx.strokeStyle = currentColor.value
    const point = getPos(x, y)
    rectStartPoint = point
}
function rectMouseMove(x: number, y: number) {
    if (!rectStartPoint) return
    const ctx = canvas.value?.getContext('2d')
    if (!ctx) return
    const point = getPos(x, y)
    const lastImg = editHistory.at(-1)
    if (!lastImg) return
    ctx.putImageData(lastImg, 0, 0)
    ctx.beginPath()
    ctx.rect(rectStartPoint.x, rectStartPoint.y, point.x - rectStartPoint.x, point.y - rectStartPoint.y)
    ctx.stroke()
}
function rectMouseUp(x: number, y: number) {
    if (!rectStartPoint) return
    const ctx = canvas.value?.getContext('2d')
    if (!ctx) return
    const lastImg = editHistory.at(-1)
    if (!lastImg) return
    ctx.putImageData(lastImg, 0, 0)
    const point = getPos(x, y)
    ctx.beginPath()
    ctx.rect(rectStartPoint.x, rectStartPoint.y, point.x - rectStartPoint.x, point.y - rectStartPoint.y)
    if (toolConfig.rect.fill)
        ctx.fill()
    else
        ctx.stroke()
    rectStartPoint = undefined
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
    if (edit.value) editCopy()
    else copy()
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

async function getBlob(): Promise<Blob|undefined> {
    return new Promise((resolve) => {
        let tmpUrl
        if (edit.value)
            tmpUrl = canvas.value!.toDataURL('image/png')
        else
            tmpUrl = currentImg.value?.src
        const tmpImg = new Image()
        const newCanvas = document.createElement('canvas')
        const newCtx = newCanvas.getContext('2d')
        if (!newCtx) return resolve(undefined)

        if (modify.rotate % 180 === 0) {
            newCanvas.width = currentImgInfo.value!.width
            newCanvas.height = currentImgInfo.value!.height
        } else {
            newCanvas.width = currentImgInfo.value!.height
            newCanvas.height = currentImgInfo.value!.width
        }

        if (canCors)
            tmpImg.crossOrigin = 'anonymous'
        tmpImg.onerror = () => resolve(undefined)
        tmpImg.src = tmpUrl
        tmpImg.onload = () => {
            newCtx.translate(newCanvas.width / 2, newCanvas.height / 2)
            newCtx.rotate(modify.rotate * Math.PI / 180)
            newCtx.drawImage(tmpImg, -tmpImg.width / 2, -tmpImg.height / 2)

            newCanvas.toBlob((blob) => {
                if (!blob) return resolve(undefined)
                resolve(blob)
            })
        }
    })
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
    const imgW = currentImgInfo.value!.width
    const imgH = currentImgInfo.value!.height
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

/**
 * 保存编辑历史
 */
function saveEditHistory() {
    const ctx = canvas.value?.getContext('2d')
    if (!ctx) return
    let data: ImageData | undefined
    try {
        data = ctx.getImageData(0, 0, canvas.value!.width, canvas.value!.height)
    }catch {/**/}
    if (!data) return
    editHistory.push(data)
    if (editHistory.length > 20) editHistory.shift() // 限制历史长度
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
