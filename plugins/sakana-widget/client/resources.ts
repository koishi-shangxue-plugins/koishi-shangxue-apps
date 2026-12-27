export interface Widget {
    mount(element: HTMLElement): void
    unmount(): void
}

export interface WidgetConstructor {
    new (options: Record<string, unknown>): Widget
    registerCharacter(name: string, data: object): void
    getCharacter(name: string): unknown
}

function createResources() {
    const style = document.createElement('link')
    style.rel = 'stylesheet'
    style.href = '/sakana-widget/public/sakana.min.css'
    const script = document.createElement('script')
    script.src = '/sakana-widget/public/sakana.min.js'
    const controller = new AbortController()
    const { signal } = controller

    function load(node: HTMLLinkElement | HTMLScriptElement) {
        return new Promise<void>((resolve, reject) => {
            node.addEventListener('load', () => resolve(), { once: true, signal })
            node.addEventListener('error', () => reject(new Error('加载组件资源失败')), { once: true, signal })
            signal.addEventListener('abort', () => reject(signal.reason), { once: true })
            document.head.appendChild(node)
        })
    }

    const ready = Promise.all([load(style), load(script)]).then(() => {
        const ctor = (window as Window & { SakanaWidget?: WidgetConstructor }).SakanaWidget
        if (!ctor) throw new Error('未找到 SakanaWidget')
        return ctor
    })

    return {
        ready,
        count: 0,
        dispose() {
            controller.abort()
            script.remove()
            style.remove()
        },
    }
}

let shared: ReturnType<typeof createResources> | undefined

// 多个组件共享脚本和样式，最后一次卸载时统一回收。
export function acquireResources() {
    const entry = shared ??= createResources()
    entry.count++
    let released = false
    return {
        ready: entry.ready,
        release() {
            if (released) return
            released = true
            if (--entry.count === 0) {
                entry.dispose()
                if (shared === entry) shared = undefined
            }
        },
    }
}
