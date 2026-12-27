import { Context } from "koishi"

export interface DownloadedFile {
  data: ArrayBuffer
  mime: string
  filename: string
}

// 超时覆盖响应体读取，卸载会同时终止在途的网络请求。
export async function fetchWithTimeout<T>(
  ctx: Context,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal: AbortSignal,
  consume: (response: Response, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted()
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timer = ctx.setTimeout(abort, timeoutMs)
  signal.addEventListener("abort", abort, { once: true })
  try {
    const response = await fetch(url, { ...init, signal: controller.signal })
    return await consume(response, controller.signal)
  } finally {
    timer()
    signal.removeEventListener("abort", abort)
  }
}

export function wait(ctx: Context, ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const cancel = ctx.setTimeout(() => {
      signal.removeEventListener("abort", abort)
      resolve()
    }, ms)
    const abort = () => {
      cancel()
      reject(signal.reason)
    }
    signal.addEventListener("abort", abort, { once: true })
  })
}

// 图片下载统一走 ctx.http.file，同样使用配置的 apiTimeout
export async function downloadFileWithTimeout(
  ctx: Context,
  url: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<DownloadedFile> {
  signal.throwIfAborted()
  const file = await ctx.http.file(url, { timeout: timeoutMs })
  signal.throwIfAborted()
  return {
    data: file.data,
    mime: file.type || file.mime || "application/octet-stream",
    filename: file.filename,
  }
}
