import { Context, h, Logger } from 'koishi'
import type { Config } from '../types'
import type { OriginalImages } from '../utils/original-images'

/**
 * 注册获取原图命令
 */
export function registerOriginalImageCommand(
  ctx: Context,
  config: Config,
  images: OriginalImages,
  logger: Logger,
  logInfo: (...args: unknown[]) => void
) {

  ctx.command(`${config.command2} <InputmessageId:text>`, { authority: 1 })
    .alias('获取原图')
    .action(async ({ session }, InputmessageId) => {
      try {
        const messageId = session.quote?.messageId || InputmessageId
        if (!messageId) return session.text(session.platform === 'qq' ? '.QQInputerror' : '.Inputerror')
        logInfo(`尝试获取背景图：\n${messageId}`)
        const originalImageURL = await images.find(session, messageId)
        if (!ctx.scope.isActive) return
        logInfo(`运势背景原图链接:\n ${originalImageURL}`)
        if (originalImageURL) {
          await session.send(h.image(originalImageURL))
          return
        }
        return session.text('.FetchIDfailed')
      } catch (error) {
        logger.error('获取运势图原图时出错: ', error)
        return session.text('.Failedtogetpictures')
      }
    })
}
