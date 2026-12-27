import type { Context } from 'koishi'

// 单次请求也受所属登录或查询的取消信号约束。
export async function fetchData<T>(ctx: Context, signal: AbortSignal, url: string,
    headers: Record<string, string>, postData?: object): Promise<T> {
    if (signal.aborted) throw new Error('请求已取消')
    const controller = new AbortController()
    const abort = () => controller.abort()
    const clear = ctx.setTimeout(abort, 30000)
    signal.addEventListener('abort', abort, { once: true })
    try {
        const response = await fetch(url, {
            method: postData ? 'POST' : 'GET',
            headers,
            body: postData ? JSON.stringify(postData) : undefined,
            signal: controller.signal,
        })
        if (!response.ok) throw new Error('HTTP ' + response.status)
        return await response.json()
    } finally {
        clear()
        signal.removeEventListener('abort', abort)
    }
}
