import { h } from "koishi"
import type { Context, Session } from "koishi"
import { getAgnesVideoConfig, type AgnesVideoModel } from "./agnes"
import type { ImageFile } from "./api"
import type { Config } from "./config"
import type { Generation } from "./currency"
import { downloadFileWithTimeout, fetchWithTimeout, wait } from "./http"
import type { AppLogger } from "./logger"
import { prepareImageForApi } from "./media"

export const AGENT_VIDEO_COMMAND = "Agent视频生成"

const MAX_STANDARD_REFERENCE_IMAGES = 8
const MAX_FLASH_REFERENCE_IMAGES = 5
const VIDEO_SECONDS_MIN = 4
const VIDEO_SECONDS_MAX = 12
// 状态接口存在查询限流，轮询保持低频，并在 429/rate limit 时继续退避
const VIDEO_POLL_INTERVAL_MS = 10_000
const VIDEO_RATE_LIMIT_BASE_DELAY_MS = 20_000
const VIDEO_MAX_RATE_LIMIT_DELAY_MS = 60_000
const ASSETS_TRANSFORM_TIMEOUT_MS = 30_000

interface AssetsLike {
  transform(content: string): Promise<string>
}

interface VideoTaskResponse {
  id?: string
  task_id?: string
  video_id?: string
  url?: string
  status?: string
  progress?: number
  metadata?: {
    url?: string
  } | null
  error?: {
    message?: string
    code?: string
    type?: string
  } | null
  detail?: string
  message?: string
}

class VideoCommandError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = "VideoCommandError"
  }
}

class VideoRequestError extends Error {
  readonly status?: number
  readonly retryAfterMs?: number

  constructor(message: string, status?: number, retryAfterMs?: number) {
    super(message)
    this.name = "VideoRequestError"
    this.status = status
    this.retryAfterMs = retryAfterMs
  }
}

export async function generateVideo(
  ctx: Context,
  session: Session,
  job: Generation,
  images: string[],
  prompt: string,
  config: Config,
  log: AppLogger,
  videoSeconds?: string | number,
): Promise<boolean> {
  if (job.signal.aborted) return false
  const quote = h.quote(session.messageId)
  let processingMessageId: string | undefined

  try {
    if (!config.disableWaitingTips) {
      const [messageId] = await session.send([
        quote,
        h.text(text(session, "processing")),
      ])
      processingMessageId = messageId
    }

    const agnes = getAgnesVideoConfig(
      config.agnesAPIkey,
      config.agnesRegion,
      config.agnesVideoModel,
    )
    const resolvedImages = await prepareVideoImages(ctx, images, config, log, job.signal)
    const seconds = resolveVideoSeconds(videoSeconds)
    const requestBody = buildVideoRequestBody(
      config.agnesVideoModel,
      prompt,
      resolvedImages,
      seconds,
    )

    if (log.enabled) {
      log.info("提交视频生成任务:", {
        model: config.agnesVideoModel,
        imageCount: resolvedImages.length,
        seconds,
        prompt: prompt.substring(0, 200),
      })
    }

    const created = await requestJson(ctx, `${agnes.apiUrl}/videos`, {
      method: "POST",
      headers: authHeaders(agnes.apiKey),
      body: JSON.stringify(requestBody),
    }, job.signal, config.apiTimeout * 1000)

    const videoId = created.video_id || created.id || created.task_id
    if (!videoId) throw new VideoCommandError("videoTaskIdMissing")

    const result = await pollVideoTask(
      ctx,
      videoId,
      agnes.model,
      agnes,
      config,
      log,
      Boolean(created.video_id),
      job.signal,
    )
    if (result.status === "failed") {
      throw new Error(taskErrorMessage(result))
    }

    const videoUrl = result.url || result.metadata?.url
    if (!videoUrl) throw new VideoCommandError("videoNoUrl")

    await deleteProcessingMessage(session, processingMessageId, log)
    processingMessageId = undefined

    return await job.deliver(() => sendVideoResult(session, videoUrl, log, job.signal))
  } catch (error) {
    await deleteProcessingMessage(session, processingMessageId, log)
    if (job.signal.aborted) return false

    if (error instanceof VideoCommandError) {
      await sendVideoText(session, quote, error.code)
    } else if (error instanceof Error && error.name === "AbortError") {
      await sendVideoText(session, quote, "apiTimeout")
    } else {
      const errorText = error instanceof Error ? error.message : String(error)
      log.error("生成视频时发生错误:", error)
      await session.send([
        quote,
        h.text(text(session, "error", [errorText])),
      ])
    }
    return false
  }
}

async function prepareVideoImages(
  ctx: Context,
  sources: string[],
  config: Config,
  log: AppLogger,
  signal: AbortSignal,
): Promise<string[]> {
  const maxReferenceImages = config.agnesVideoModel === "agnes-video-2.5-flash"
    ? MAX_FLASH_REFERENCE_IMAGES
    : MAX_STANDARD_REFERENCE_IMAGES
  if (sources.length > maxReferenceImages) {
    throw new VideoCommandError("videoTooManyImages")
  }

  const result: string[] = []
  for (const source of sources) {
    const resolved = await resolveImageForVideo(ctx, source, config, log, signal)
    if (!resolved) throw new VideoCommandError("invalidimage")
    result.push(resolved)
  }
  return result
}

async function resolveImageForVideo(
  ctx: Context,
  source: string,
  config: Config,
  log: AppLogger,
  signal: AbortSignal,
): Promise<string | null> {
  try {
    const file = await downloadFileWithTimeout(ctx, source, config.apiTimeout * 1000, signal)
    const prepared = await prepareImageForApi(ctx, file, config, log)
    const dataUri = toDataUri(prepared)
    const assets = getAssets(ctx)

    if (assets) {
      try {
        const transformed = await withAssetsTimeout(ctx, assets.transform(h.image(dataUri).toString()), signal)
        const uploaded = extractHttpUrl(transformed)
        if (uploaded) return uploaded
      } catch (error) {
        log.warn("参考图片转存失败，回退到直接图片数据:", error)
      }
    }

    if (/^https?:\/\//i.test(source)) return source
    return dataUri
  } catch (error) {
    log.error(`下载或处理参考图片失败: ${source}`, error)
    return null
  }
}

function buildVideoRequestBody(
  model: AgnesVideoModel,
  prompt: string,
  images: string[],
  seconds: number,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    prompt,
    seconds: String(seconds),
    mode: "text",
    size: "720P",
    aspect_ratio: "16:9",
    n: 1,
  }

  if (images.length === 1) {
    body.mode = "keyframe"
    body.first_frame = images[0]
  } else if (images.length === 2) {
    body.mode = "keyframe"
    body.first_frame = images[0]
    body.last_frame = images[1]
  } else if (images.length > 2) {
    body.mode = "reference"
    body.prompt = buildReferencePrompt(prompt, images.length)
    body.images = images
  }

  return body
}

export function resolveVideoSeconds(
  value: string | number | undefined,
): number {
  const parsed = Number(value)
  const requested = Number.isFinite(parsed) ? parsed : 5
  return Math.min(VIDEO_SECONDS_MAX, Math.max(VIDEO_SECONDS_MIN, Math.round(requested)))
}

function buildReferencePrompt(prompt: string, count: number): string {
  if (/<\s*Picture\s*\d/i.test(prompt)) return prompt
  const references = Array.from({ length: count }, (_, index) => `<Picture ${index + 1}>`).join("、")
  return `请以 ${references} 作为参考素材，保持主体、角色和风格一致：${prompt}`
}

async function pollVideoTask(
  ctx: Context,
  videoId: string,
  model: AgnesVideoModel,
  agnes: { apiKey: string; queryUrl: string; apiUrl: string },
  config: Config,
  log: AppLogger,
  useVideoIdQuery: boolean,
  signal: AbortSignal,
): Promise<VideoTaskResponse> {
  let nextDelayMs = VIDEO_POLL_INTERVAL_MS
  let rateLimitBackoffMs = 0
  let lastLogKey = ""

  // 单次查询沿用 apiTimeout，避免异常任务无限轮询并长期占用用户。
  const deadline = Date.now() + 30 * 60_000
  while (Date.now() < deadline) {
    signal.throwIfAborted()
    try {
      const query = buildPollUrl(agnes, videoId, model, useVideoIdQuery)
      const data = await requestJson(ctx, query, {
        method: "GET",
        headers: authHeaders(agnes.apiKey),
      }, signal, Math.min(config.apiTimeout * 1000, deadline - Date.now()))
      const status = (data.status || "").toLowerCase()

      if (["failed", "cancelled", "canceled", "expired"].includes(status)) return { ...data, status: "failed" }
      if (isVideoResultReady(data)) return data
      const logKey = `${status}|${data.progress ?? ""}`
      if (log.enabled && logKey !== lastLogKey) {
        lastLogKey = logKey
        log.info(`视频生成进度: ${status || "unknown"}${data.progress !== undefined ? ` ${data.progress}%` : ""}`)
      }
      nextDelayMs = VIDEO_POLL_INTERVAL_MS
      rateLimitBackoffMs = 0
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      signal.throwIfAborted()
      if (/(^|\D)404(\D|$)/.test(message) || /not found/i.test(message)) throw error

      const isRateLimited = error instanceof VideoRequestError
        ? error.status === 429 || isRateLimitError(message)
        : isRateLimitError(message)

      if (isRateLimited) {
        const retryAfterMs = error instanceof VideoRequestError && error.retryAfterMs !== undefined
          ? error.retryAfterMs
          : 0
        rateLimitBackoffMs = Math.min(
          Math.max(
            rateLimitBackoffMs === 0
              ? VIDEO_RATE_LIMIT_BASE_DELAY_MS
              : rateLimitBackoffMs * 2,
            retryAfterMs,
          ),
          VIDEO_MAX_RATE_LIMIT_DELAY_MS,
        )
        nextDelayMs = rateLimitBackoffMs
        log.warn("查询视频任务触发限流，已延长轮询间隔:", message)
      } else {
        nextDelayMs = Math.min(
          Math.max(nextDelayMs + VIDEO_POLL_INTERVAL_MS, VIDEO_POLL_INTERVAL_MS),
          VIDEO_MAX_RATE_LIMIT_DELAY_MS,
        )
        log.warn("查询视频任务失败，稍后重试:", message)
      }
    }

    await wait(ctx, Math.min(nextDelayMs, Math.max(0, deadline - Date.now())), signal)
  }
  throw new VideoCommandError("apiTimeout")
}

function isVideoResultReady(data: VideoTaskResponse): boolean {
  const progress = data.progress
  return (data.status || "").toLowerCase() === "completed"
    && Boolean(data.url || data.metadata?.url)
    && (progress === undefined || progress === null || progress >= 100)
}

function isRateLimitError(message: string): boolean {
  return /(^|\D)429(\D|$)/.test(message)
    || /rate\s*limit/i.test(message)
    || /too\s*many\s*requests/i.test(message)
}

function buildPollUrl(
  agnes: { apiUrl: string; queryUrl: string },
  videoId: string,
  model: AgnesVideoModel,
  useVideoIdQuery: boolean,
): string {
  if (!useVideoIdQuery) {
    return `${agnes.apiUrl}/videos/${encodeURIComponent(videoId)}`
  }

  const query = new URL(agnes.queryUrl)
  query.searchParams.set("video_id", videoId)
  query.searchParams.set("model_name", model)
  return query.toString()
}

async function requestJson(
  ctx: Context,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<VideoTaskResponse> {
  return fetchWithTimeout(ctx, url, init, timeoutMs, signal, async response => {
    if (!response.ok) {
      throw new VideoRequestError(
        await parseErrorMessage(response),
        response.status,
        parseRetryAfter(response.headers.get("retry-after")),
      )
    }
    return await response.json() as VideoTaskResponse
  })
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined

  const seconds = Number(value)
  if (Number.isFinite(seconds)) {
    return Math.max(0, seconds * 1000)
  }

  const date = Date.parse(value)
  if (Number.isFinite(date)) {
    return Math.max(0, date - Date.now())
  }

  return undefined
}

async function parseErrorMessage(response: Response): Promise<string> {
  const text = await response.text()
  if (!text) return `HTTP error! status: ${response.status}`

  try {
    const data = JSON.parse(text) as VideoTaskResponse & Record<string, unknown>
    const message = (data as { error?: { message?: string } }).error?.message
      || data.message
      || data.detail
      || (data.error?.code)
    if (message) return String(message)
  } catch {}

  return text.length > 500 ? `${text.slice(0, 500)}...` : text
}

function taskErrorMessage(data: VideoTaskResponse): string {
  return data.error?.message
    || data.error?.code
    || data.message
    || data.detail
    || "视频生成失败"
}

function authHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  }
}

function toDataUri(file: ImageFile): string {
  return `data:${file.mime};base64,${Buffer.from(file.data).toString("base64")}`
}

function getAssets(ctx: Context): AssetsLike | undefined {
  const assets = (ctx as unknown as { assets?: AssetsLike }).assets
  return assets && typeof assets.transform === "function" ? assets : undefined
}

function extractHttpUrl(content: string): string | null {
  for (const element of h.parse(content)) {
    const value = findUrlInElement(element)
    if (value && /^https?:\/\//i.test(value)) return value
  }
  return null
}

async function withAssetsTimeout<T>(ctx: Context, promise: Promise<T>, signal: AbortSignal): Promise<T> {
  const timer = new AbortController()
  const cancel = () => timer.abort()
  signal.throwIfAborted()
  signal.addEventListener("abort", cancel, { once: true })
  try {
    const timeout = wait(ctx, ASSETS_TRANSFORM_TIMEOUT_MS, timer.signal).then(() => {
      throw new Error("图片转存超时")
    })
    return await Promise.race([promise, timeout])
  } finally {
    signal.removeEventListener("abort", cancel)
    cancel()
  }
}

function findUrlInElement(element: any): string | null {
  if (element?.type === "text") {
    const content = element.attrs?.content
    return typeof content === "string" && content.trim() ? content.trim() : null
  }

  if (element?.type === "img" || element?.type === "image") {
    const source = element.attrs?.src || element.attrs?.url
    if (typeof source === "string" && source.trim()) return source.trim()
  }

  for (const child of element?.children || []) {
    const nested = findUrlInElement(child)
    if (nested) return nested
  }
  return null
}

async function sendVideoResult(session: Session, url: string, log: AppLogger, signal: AbortSignal): Promise<string[]> {
  try {
    const ids = await session.send(h.video(url))
    if (ids?.length) return ids
  } catch (error) {
    log.warn("发送视频消息失败，改为发送链接:", error)
  }
  signal.throwIfAborted()
  return session.send(url)
}

async function sendVideoText(
  session: Session,
  quote: h,
  key: string,
): Promise<void> {
  await session.send([quote, h.text(text(session, key))])
}

function text(session: Session, key: string, args: unknown[] = []): string {
  return session.text(`commands.${AGENT_VIDEO_COMMAND}.messages.${key}`, args)
}

async function deleteProcessingMessage(
  session: Session,
  messageId: string | undefined,
  log: AppLogger,
): Promise<void> {
  if (!messageId) return
  try {
    await session.bot.deleteMessage(session.channelId, messageId)
  } catch (error) {
    log.warn("删除视频处理中提示消息失败:", error)
  }
}
