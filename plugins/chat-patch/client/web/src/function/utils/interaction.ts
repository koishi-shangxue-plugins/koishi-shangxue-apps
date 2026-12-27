import { MenuEventData } from '../../function/elements/information';
import { onMounted, onUnmounted, ref, watch, ShallowRef, shallowRef, Ref } from 'vue';
import { backend } from '../../runtime/backend';

/**
 * 是否应该自动聚焦输入框
 * @returns
 */
export function shouldAutoFocus(): boolean {
    // 桌面端
    if (backend.type !== 'web') {
        // 除了苹果的不知道啥东西,都可以
        if (['electron', 'tauri'].includes(backend.type)) {
            return true
        }
        return false
    }
    // web端
    else {
        // 移动端浏览器不自动聚焦
        if (/Mobile|Android|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent)) {
            return false
        }
        return true
    }
}

/**
 * 判断是不是机器人
 * @param id 用户id
 * @returns
 */
export function isRobot(id: number | string): boolean {
    id = Number(id)
    if (id >= 4010000000 && id <= 4019999999) return true
    if (id >= 2854196301 && id <= 2854216399) return true
    if (id >= 3889000000 && id <= 3889999999) return true
    if (id === 66600000) return true
    return false
}

//#region == use封装 ========================================
/**
 * 用来封装一个停留事件的处理, 支持传递额外上下文
 * 适用于鼠标或触摸事件，停留一段时间后触发
 * 例如：长按菜单,鼠标悬浮等
 * @param getPos 从事件里提取坐标的函数
 * @param continueTime 成功的持续时间
 * @param hooks 钩子函数 支持成功时,失败时,退出时
 * @returns {
 *   acceptStartEvent: (event: T, exArg?: E) => void, // 接受开始事件
 *   acceptUpdateEvent: (event: T) => void, // 接受更新事件
 *   acceptEndEvent: (event: T) => void // 接受结束事件
 * }
 */
export function useStayEvent<T extends Event, C>(
    getPos: (event: T) => { x: number, y: number } | void,
    hooks: {
        onFit?: ((eventData: MenuEventData, ctx: C) => void)
        | ((eventData: MenuEventData) => void)
        | ((ctx: C) => void)
        | (() => void)
        onLeave?: ((ctx: C) => void)
        | (() => void)
        onFail?: ((ctx: C) => void)
        | (() => void)
    },
    continueTime: number,
): {
    handle: (event: T, ctx?: C | undefined) => void,
    handleEnd: (event: T) => void,
} {
    // 表示结束
    let end: boolean = true
    // 表示是否符合条件
    let fit: boolean = false
    // 记录开始位置
    let startPos: { x: number, y: number } | undefined = undefined
    // settiemout
    let timeout: number
    // 开始时事件数据
    let startEventData: MenuEventData
    // 额外参数
    let ctx: C | undefined
    const handle = (event: T, _ctx?: C | undefined) => {
        if (end) _acceptStartEvent(event, _ctx)
        else _acceptUpdateEvent(event)
    }
    const handleEnd = (event: T) => {
        if (end) return
        _acceptEndEvent(event)
    }
    const _acceptStartEvent = (event: T, _ctx?: C | undefined) => {
        fit = false
        end = false
        ctx = _ctx
        startPos = getPos(event) as { x: number, y: number }
        if (!startPos) return
        startEventData = {
            x: startPos.x,
            y: startPos.y,
            target: event.target as HTMLElement,
        }
        timeout = setTimeout(() => {
            fit = true
            _callFit()
        }, continueTime) as unknown as number
    }
    const _acceptUpdateEvent = (event: T) => {
        if (end) return
        const pos = getPos(event)
        if (!pos) return
        if (!startPos) return
        // 位置改变
        if (Math.abs(pos.x - startPos.x) > 10 ||
            Math.abs(pos.y - startPos.y) > 10) {
            _setEnd()
        }
    }
    const _acceptEndEvent = (event: T) => {
        if (end) return
        _setEnd()
        if (getPos(event)) _acceptUpdateEvent(event)
    }
    // ==工具函数=====================================
    const _setEnd = () => {
        end = true
        if (fit) _callLeave()
        else _callFail()
        // 清除定时器
        clearTimeout(timeout)
    }
    const _callFit = () => {
        if (hooks.onFit?.length === 0) {
            (hooks.onFit as () => void)()
        } else if (hooks.onFit?.length === 1) {
            let arg
            if (ctx) arg = ctx
            else arg = startEventData;

            (hooks.onFit as (arg: MenuEventData | C) => void)(arg)
        } else if (hooks.onFit?.length === 2) {
            (hooks.onFit as (eventData: MenuEventData, ctx?: C) => void)(startEventData, ctx)
        }
    }
    const _callLeave = () => {
        if (hooks.onLeave?.length === 0) {
            (hooks.onLeave as () => void)()
        } else if (hooks.onLeave?.length === 1) {
            (hooks.onLeave as (ctx?: C) => void)(ctx)
        }
    }
    const _callFail = () => {
        if (hooks.onFail?.length === 0) {
            (hooks.onFail as () => void)()
        } else if (hooks.onFail?.length === 1) {
            (hooks.onFail as (ctx?: C) => void)(ctx)
        }
    }
    return {
        handle,
        handleEnd,
    }
}

/**
 * 使用事件监听器
 * @param target 目标dom
 * @param event 事件
 * @param callback 回调
 */
export function useEventListener<T extends keyof DocumentEventMap>(
    target: Document,
    event: T,
    callback: (event: DocumentEventMap[T]) => void) {
    // 如果你想的话，
    // 也可以用字符串形式的 CSS 选择器来寻找目标 DOM 元素
    onMounted(() => target.addEventListener(event, callback))
    onUnmounted(() => target.removeEventListener(event, callback))
}

let viewportUnitsCache: { vw: ShallowRef<number>, vh: ShallowRef<number> } | undefined
export function useViewportUnits(): { vw: ShallowRef<number>, vh: ShallowRef<number> } {
    if (viewportUnitsCache)
        return viewportUnitsCache

    const vw = shallowRef(window.innerWidth / 100)
    const vh = shallowRef(window.innerHeight / 100)

    const updateUnits = () => {
        vw.value = window.innerWidth / 100
        vh.value = window.innerHeight / 100
    }

    onMounted(() => {
        window.addEventListener('resize', updateUnits)
    })

    onUnmounted(() => {
        window.removeEventListener('resize', updateUnits)
    })

    viewportUnitsCache = { vw, vh }

    return { vw, vh }
}

/**
 * 添加一个按键监听，支持组合键，注意，不支持多普通键组合，如`a+b`
 * @param keys 按键
 * @param callback 回调，返回true则阻断事件传播
 */
export function useKeyboard(...args: [string, ...string[], () => boolean | undefined]) {
    if (args.length > 2) {
        const cb = args.at(-1) as () => boolean | undefined
        for (const key of args.slice(0, -1)) {
            if (typeof key !== 'string') continue
            useKeyboard(key, cb)
        }
        return
    }
    // 支持组合键，如 'ctrl+shift+alt+s' 或 'a+b+c'
    const keyList = args[0].toLowerCase().split('+').map(k => k.trim())
    const cb = args[1] as () => boolean | undefined
    const modifierKeys = ['ctrl', 'shift', 'alt', 'meta'] as const
    const isModifier = (key: string): key is typeof modifierKeys[number] => modifierKeys.some(item => item === key)

    useEventListener(document, 'keydown', (event) => {
        let allMatch = true

        for (const key of keyList) {
            if (isModifier(key)) {
                if (!event[`${key}Key` as const]) {
                    allMatch = false
                    break
                }
            }
            // 普通键
            else if (event.key.toLowerCase() !== key) {
                allMatch = false
                break
            }
        }

        // 只在所有键都匹配时触发
        if (allMatch) {
            const re = cb()
            if (re) {
                event.preventDefault()
                event.stopPropagation()
            }
        }
    })
}


function localStorageGetItem(key: string): string | null {
    if (backend.type === 'electron') {
        return backend.callSync('opt:get', key)
    } else {
        // eslint-disable-next-line no-restricted-globals
        return localStorage.getItem(key)
    }
}

function localStorageSetItem(key: string, value: string): void {
    if (backend.type === 'electron') {
        backend.callSync('opt:store', { key, value })
    } else {
        // eslint-disable-next-line no-restricted-globals
        localStorage.setItem(key, value)
    }
}

/**
 * 使用 localStorage
 * @param key 保存的键值
 * @param defaultValue 默认值
 * @returns
 */
export function useLocalStorage<T>(key: string, defaultValue: T): Ref<T> {
    const parser = (data: string) => {
        return JSON.parse(data).value as T
    }
    const serializer = (data: T) => {
        return JSON.stringify({ value: data })
    }
    const storageData = localStorageGetItem(key)
    const data = ref<T>(storageData ? parser(storageData) : defaultValue)
    watch(
        data,
        (newValue) => {
            localStorageSetItem(key, serializer(newValue))
        },
        { deep: true },
    )
    return data as Ref<T>
}
