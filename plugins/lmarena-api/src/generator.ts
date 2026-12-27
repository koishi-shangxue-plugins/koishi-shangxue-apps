import { Context, h, Session } from "koishi"
import type { Config } from "./config"
import type { AppLogger } from "./logger"
import { API_URL_HTML_ERROR, callImageApi } from "./api"
import type { Generation } from "./currency"
import { getAgnesConfig } from "./agnes"
import { resolveApiModeForInput } from "./mode"
import { resolveApiParamsForMode } from "./params"
import { extractRatioFromPrompt, extractSizeFromPrompt, getImageSize, isAutoSize, resolveSizeParams } from "./image-size"
import { downloadFileWithTimeout } from "./http"
import { prepareImageForApi } from "./media"

// 统一处理图片下载、API 调用、货币扣除与结果发送
export async function generateImage(
  ctx: Context,
  session: Session,
  job: Generation,
  images: string[],
  prompt: string,
  config: Config,
  log: AppLogger,
  imagesNumber?: number,
): Promise<boolean> {
  if (job.signal.aborted) return false
  const quote = h.quote(session.messageId)
  let processingMessageId: string | undefined

  try {
    const effectiveImagesNumber = imagesNumber ?? 1
    const mode = resolveApiModeForInput(config, images.length > 0)
    const agnes = config.agnesMode
      ? getAgnesConfig(config.agnesAPIkey, config.apiParams_generations, config.agnesRegion, config.agnesModel)
      : undefined
    const apiUrl = agnes?.apiUrl ?? config.apiUrl
    const apiKey = agnes?.apiKey ?? config.apiKey
    let apiParams = agnes?.apiParams ?? resolveApiParamsForMode(config, mode)
    if (imagesNumber !== undefined) {
      apiParams = {
        ...apiParams,
        n: String(imagesNumber),
      }
    }

    if (!config.disableWaitingTips) {
      const [messageId] = await session.send([
        quote,
        h.text(session.text(`commands.${config.basename}.messages.processing`)),
      ])
      processingMessageId = messageId
    }

    const files = images.length > 0
      ? await Promise.all(
        images.map(async src => {
          try {
            const file = await downloadFileWithTimeout(ctx, src, config.apiTimeout * 1000, job.signal)
            return await prepareImageForApi(ctx, file, config, log)
          } catch (error) {
            log.error(`下载或处理图片失败: ${src}`, error)
            return null
          }
        }),
      ).then(results => results.filter((file): file is NonNullable<typeof file> => file !== null))
      : []

    if (job.signal.aborted) return false
    if (files.length === 0 && images.length > 0) {
      await session.send(h.text(session.text(`commands.${config.basename}.messages.invalidimage`)))
      return false
    }

    if (files.length === 0 && mode === "edits") {
      await session.send(h.text(session.text(`commands.${config.basename}.messages.editsNeedImage`)))
      return false
    }

    if (files.length > 0 && mode === "generations" && !config.agnesMode) {
      await session.send(h.text(session.text(`commands.${config.basename}.messages.generationsNoImage`)))
      return false
    }

    // 尺寸决策优先级：提示词像素尺寸 > 提示词画面比例 > 参考图方向 > 配置值
    // 文生图没有额外尺寸线索时保留 auto，避免把 New API 的服务端自动尺寸误算成固定方图。
    const imageSize = files.length > 0 ? getImageSize(Buffer.from(files[0].data)) : null
    const configuredSize = apiParams.size || ""
    const dynamic = resolveSizeParams({
      configuredSize,
      prompt,
      width: imageSize?.width,
      height: imageSize?.height,
      hasInputImage: files.length > 0,
      agnesMode: config.agnesMode,
    })
    apiParams = {
      ...apiParams,
      size: dynamic.size,
      ...(dynamic.ratio ? { ratio: dynamic.ratio } : {}),
    }
    // 注意：apiParams.size 此时已被覆盖，configured 必须用提前保存的原值，否则日志会误导排查
    log.info("最终请求尺寸:", {
      configured: configuredSize,
      auto: isAutoSize(configuredSize),
      promptRatio: extractRatioFromPrompt(prompt) || "无",
      promptSize: extractSizeFromPrompt(prompt) || "无",
      inputWidth: imageSize?.width,
      inputHeight: imageSize?.height,
      ...dynamic,
    })

    const result = await callImageApi(ctx, files, prompt, {
      apiUrl,
      apiKey,
      apiMode: mode,
      apiParams,
      imagesNumber: effectiveImagesNumber,
      agnesMode: config.agnesMode,
      signal: job.signal,
      timeoutMs: config.apiTimeout * 1000,
      log,
    })

    if (job.signal.aborted) return false
    if (!result || (Array.isArray(result) && result.length === 0)) {
      await session.send(h.text(session.text(`commands.${config.basename}.messages.failed`)))
      return false
    }

    return await job.deliver(() => session.send(
      Array.isArray(result) ? result.map(url => h.image(url)) : h.image(result),
    ))
  } catch (error) {
    if (job.signal.aborted) return false
    log.error("处理图片时发生错误:", error)
    const errorText = error instanceof Error ? error.message : String(error)
    if (error instanceof Error && error.name === "AbortError") {
      await session.send(h.text(session.text(`commands.${config.basename}.messages.apiTimeout`)))
    } else if (errorText === API_URL_HTML_ERROR) {
      await session.send(h.text(session.text(`commands.${config.basename}.messages.invalidApiUrl`)))
    } else if (isNotFoundError(errorText)) {
      await session.send(h.text(session.text(`commands.${config.basename}.messages.apiModeHint`)))
    } else {
      await session.send(h.text(session.text(`commands.${config.basename}.messages.error`, [errorText])))
    }
    return false
  } finally {
    await deleteProcessingMessage(session, processingMessageId, log)
  }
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
    log.warn("删除处理中提示消息失败:", error)
  }
}

function isNotFoundError(message: string): boolean {
  const lower = message.toLowerCase()
  return lower.includes("not found") || /(^|\D)404(\D|$)/.test(message)
}
