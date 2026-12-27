import { Context, h, Logger } from 'koishi'
import type { Config } from '../types'
import type { OriginalImages } from '../utils/original-images'
import { createBackgroundPicker } from '../utils/background'
import { getJrys } from '../utils/jrys'
import { createSignIn } from '../utils/database'
import { convertToBase64image, encodeTimestamp, getImageFile } from '../utils/image'
import { renderFortuneCardImage } from '../utils/render-card'
import { sendImageMessage } from '../utils/message-sender'

/**
 * 注册今日运势主命令
 */
export function registerJrysCommand(
  ctx: Context,
  config: Config,
  images: OriginalImages,
  logger: Logger,
  logInfo: (...args: unknown[]) => void
) {
  let disposed = false
  const pickBackground = createBackgroundPicker(ctx, config)
  const signIn = createSignIn(ctx, config, () => disposed)
  ctx.on('dispose', () => { disposed = true })
  ctx.command(`${config.command}`, { authority: 1 })
    .userFields(["id"])
    .option('split', '-s 以图文输出今日运势')
    .action(async ({ session, options }) => {
      if (disposed) return
      const now = new Date()
      const dJson = await getJrys(session, config, logInfo, now)
      if (disposed) return
      const hints = config.Checkin_HintText && config.Checkin_HintText !== 'unset'
        ? await session.send(config.Checkin_HintText) : []
      // 只在素材和卡片就绪后结算；重试发送时复用同一笔结果。
      let settlement: Promise<boolean> | undefined
      let settlementFailed = false
      const settle = () => settlement ??= signIn(session.userId, session.channelId, session.user?.id, now)
        .catch(error => {
          settlementFailed = true
          throw error
        })
      const retries = config.retryexecute && Number.isFinite(config.maxretrytimes) ? config.maxretrytimes : 0

      try {
        for (let attempt = 0; ; attempt++) {
          if (disposed) return
          try {
            const url = await pickBackground()
            if (disposed) return
            if (options.split) {
              const image = await convertToBase64image(ctx, url, logInfo)
              if (disposed) return
              const hasSignedInToday = await settle()
              if (disposed) return
              const text = [dJson.fortuneSummary, dJson.luckyStar, dJson.signText, dJson.unsignText].join('\n\n')
              const message = [h.image(image), h.text(text)]
              if (config.enablecurrency) {
                message.push(h.text(hasSignedInToday ? session.text('.hasSignedInTodaysplit')
                  : session.text('.CurrencyGetbackgroundimagesplit', [config.maintenanceCostPerUnit])))
              }
              const ids = await session.send(message)
              await images.record(session, ids, encodeTimestamp(new Date().toISOString()), url)
            } else {
              const { buffer, mimeType } = await getImageFile(ctx, url)
              if (disposed) return
              const simple = config.GetOriginalImage_Command_HintText === '0'
              const image = simple ? buffer : await renderFortuneCardImage(ctx, session, config, dJson, buffer, mimeType, logInfo, now)
              if (disposed) return
              const hasSignedInToday = await settle()
              if (disposed) return
              await sendImageMessage(ctx, session, config, dJson, image, simple ? mimeType : 'image/png', url, hasSignedInToday, images, logger, logInfo)
            }
            return
          } catch (error) {
            if (disposed) return
            logger.warn('今日运势生成失败', error)
            if (settlementFailed) return '签到结算失败，请稍后重试'
            if (attempt >= retries) return '今日运势生成失败，请稍后重试'
          }
        }
      } finally {
        if (!disposed && config.recallCheckin_HintText) {
          for (const id of hints) await session.bot.deleteMessage(session.channelId, id).catch(error => logger.warn(error))
        }
      }
    })
}
