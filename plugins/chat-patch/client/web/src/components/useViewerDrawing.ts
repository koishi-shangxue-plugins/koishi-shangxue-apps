import { computed, onScopeDispose, shallowReactive, shallowRef, type Ref } from 'vue'
import type { EditToolType } from './useViewerMotion'

export const colorMap = {
    red: '#F0534C',
    yellow: '#FDC700',
    green: '#04C160',
    blue: '#0EAFFF',
    purple: '#6566F4',
    black: '#000000',
    white: '#ffffff',
}
export const lineWidthList = [3, 5, 10, 15, 20]

type Point = { x: number; y: number }
type Color = keyof typeof colorMap
type Brush = { color: Color; width: number }

// 每个预览窗口独立保存画笔、当前笔画和撤销记录。
export function useViewerDrawing(
    canvas: Readonly<Ref<HTMLCanvasElement | null>>,
    getPos: (x: number, y: number) => Point,
) {
    const currentTool = shallowRef<EditToolType>('hand')
    const toolConfig = {
        pen: shallowReactive<Brush>({ color: 'red', width: 5 }),
        rect: shallowReactive<Brush & { fill: boolean }>({ color: 'red', width: 5, fill: false }),
    }
    const brush = computed(() => currentTool.value === 'hand' ? undefined : toolConfig[currentTool.value])
    const currentColor = computed(() => brush.value?.color)
    const currentLineWidth = computed(() => brush.value?.width)
    const history: ImageData[] = []
    let start: Point | undefined

    function selectColor(color: Color) {
        if (brush.value) brush.value.color = color
    }

    function selectLineWidth(width: number) {
        if (brush.value) brush.value.width = width
    }

    function switchTool(tool: EditToolType) {
        start = undefined
        currentTool.value = tool
    }

    function resetDrawing() {
        switchTool('hand')
        history.length = 0
    }
    onScopeDispose(resetDrawing)

    function editUndo() {
        const ctx = canvas.value?.getContext('2d')
        if (!ctx) return
        start = undefined
        const last = history.pop()
        if (last) ctx.putImageData(last, 0, 0)
    }

    function begin(x: number, y: number) {
        const ctx = canvas.value?.getContext('2d')
        const style = brush.value
        start = undefined
        if (!ctx || !style) return

        // 大图按像素内存限制撤销记录，至少保留当前笔画的底图。
        try {
            const image = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height)
            const limit = Math.max(1, Math.min(20, Math.floor(128 * 1024 * 1024 / image.data.byteLength)))
            history.push(image)
            while (history.length > limit) history.shift()
        } catch {
            // 跨域图片无法读取底图，避免用上一笔的快照绘制矩形。
            if (currentTool.value === 'rect') return
        }
        ctx.fillStyle = ctx.strokeStyle = colorMap[style.color]
        ctx.lineWidth = style.width
        start = getPos(x, y)
        if (currentTool.value === 'pen') dot(ctx, start)
    }

    function dot(ctx: CanvasRenderingContext2D, point: Point) {
        ctx.beginPath()
        ctx.arc(point.x, point.y, ctx.lineWidth / 2, 0, Math.PI * 2)
        ctx.fill()
    }

    function drawPen(x: number, y: number) {
        const ctx = canvas.value?.getContext('2d')
        if (!ctx || !start) return
        const end = getPos(x, y)
        ctx.beginPath()
        ctx.moveTo(start.x, start.y)
        ctx.lineTo(end.x, end.y)
        ctx.stroke()
        dot(ctx, end)
        start = end
    }

    function drawRect(x: number, y: number, finish = false) {
        const ctx = canvas.value?.getContext('2d')
        const last = history.at(-1)
        if (!ctx || !start || !last) return
        const end = getPos(x, y)
        ctx.putImageData(last, 0, 0)
        ctx.beginPath()
        ctx.rect(start.x, start.y, end.x - start.x, end.y - start.y)
        if (finish && toolConfig.rect.fill) ctx.fill()
        else ctx.stroke()
    }

    const drawingTools = {
        pen: {
            down: begin,
            move: drawPen,
            up(x: number, y: number) {
                drawPen(x, y)
                start = undefined
            },
        },
        rect: {
            down: begin,
            move: drawRect,
            up(x: number, y: number) {
                drawRect(x, y, true)
                start = undefined
            },
        },
    }

    return {
        currentTool, currentColor, currentLineWidth, toolConfig, drawingTools,
        switchTool, selectColor, selectLineWidth, editUndo, resetDrawing,
    }
}
