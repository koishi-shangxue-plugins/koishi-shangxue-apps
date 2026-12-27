import type { Context, Logger, Session } from 'koishi'
import type { Config, JrysData } from '../types'

interface MarkdownMessage {
  msg_type: number
  msg_id?: string
  markdown: { content?: string }
  keyboard?: { content?: unknown }
}

export async function sendmarkdownMessage(
  ctx: Context,
  session: Session,
  message: MarkdownMessage | null,
  logger: Logger,
  logInfo: (...args: unknown[]) => void
): Promise<unknown> {
  logInfo(message)
  if (!message || !ctx.scope.isActive) return
  try {
    const { guild, user } = session.event
    type Sender = {
      sendMessage(id: string, content: unknown): Promise<unknown>
      sendPrivateMessage(id: string, content: unknown): Promise<unknown>
    }
    const { qq, qqguild, channelId } = session as Session & { qq?: Sender, qqguild?: Sender }
    if (guild?.id) {
      if (qq) return await qq.sendMessage(channelId, message)
      if (qqguild) return await qqguild.sendMessage(channelId, message)
    } else if (user?.id && qq) {
      return await qq.sendPrivateMessage(user.id, message)
    }
  } catch (error) {
    logger.error('发送 markdown 消息时出错', error)
  }
  return undefined
}

export async function markdown(
  ctx: Context,
  session: Session,
  encodedMessageTime: string,
  imageUrl: string,
  imageToload: string,
  dJson: JrysData,
  config: Config,
  logger: Logger,
  logInfo: (...args: unknown[]) => void
): Promise<MarkdownMessage | null> {
  const markdownMessage: MarkdownMessage = {
    msg_type: 2,
    markdown: {},
    keyboard: {},
  }

  markdownMessage.msg_id = session.messageId

  let originalWidth: number
  let originalHeight: number
  const sizeMatch = imageUrl.match(/\?px=(\d+)x(\d+)$/)
  if (sizeMatch) {
    originalWidth = parseInt(sizeMatch[1], 10)
    originalHeight = parseInt(sizeMatch[2], 10)
  } else {
    const image = await ctx.canvas.loadImage(imageToload || imageUrl) as Awaited<ReturnType<typeof ctx.canvas.loadImage>> & { width?: number; height?: number }
    try {
      originalWidth = image.naturalWidth || image.width
      originalHeight = image.naturalHeight || image.height
    } finally {
      await image.dispose()
    }
  }

  if (config.markdown_button_mode === 'raw') {
    try {
      const rawMarkdownContent = config.nested.raw_markdown_button_content
      const rawMarkdownKeyboard = config.nested.raw_markdown_button_keyboard
      const qqbotatuser = session.isDirect ? '\n' : `<qqbot-at-user id="${session.userId}" />`
      const replacedMarkdownContent = replacePlaceholders(rawMarkdownContent, {
        session,
        qqbotatuser,
        config,
        img_pxpx: `img#${originalWidth}px #${originalHeight}px`,
        img_url: imageUrl,
        encodedMessageTime,
        dJson,
      })
      const replacedMarkdownKeyboard = replacePlaceholders(rawMarkdownKeyboard, {
        session,
        qqbotatuser,
        config,
        encodedMessageTime,
        dJson,
      })
        .replace(/^[\s\S]*?"keyboard":\s*/, '')
        .replace(/\\n/g, '')
        .replace(/\\"/g, '"')
        .trim()

      const keyboard: unknown = JSON.parse(replacedMarkdownKeyboard)

      markdownMessage.markdown = { content: replacedMarkdownContent }
      markdownMessage.keyboard = { content: keyboard }
    } catch (error) {
      logger.error('解析原生 Markdown 出错', error)
      return null
    }
  }

  logInfo(`Markdown 模板参数: ${JSON.stringify(markdownMessage, null, 2)}`)
  return markdownMessage
}

export async function plainTextImageMarkdown(
  ctx: Context,
  session: Session,
  imageUrl: string,
  imageToload: string,
  dJson: JrysData,
  logInfo: (...args: unknown[]) => void
): Promise<MarkdownMessage> {
  let originalWidth: number
  let originalHeight: number
  const sizeMatch = imageUrl.match(/\?px=(\d+)x(\d+)$/)
  if (sizeMatch) {
    originalWidth = parseInt(sizeMatch[1], 10)
    originalHeight = parseInt(sizeMatch[2], 10)
  } else {
    const image = await ctx.canvas.loadImage(imageToload || imageUrl) as Awaited<ReturnType<typeof ctx.canvas.loadImage>> & { width?: number; height?: number }
    try {
      originalWidth = image.naturalWidth || image.width
      originalHeight = image.naturalHeight || image.height
    } finally {
      await image.dispose()
    }
  }

  const markdownMessage: MarkdownMessage = {
    msg_type: 2,
    markdown: {
      content: [
        '## 今日运势',
        `### 您今天的运势是：${dJson.fortuneSummary}`,
        dJson.signText,
        dJson.unsignText,
        `![img#${originalWidth}px #${originalHeight}px](${imageUrl})`,
      ].join('\n\n'),
    },
  }

  markdownMessage.msg_id = session.messageId
  return markdownMessage
}

function replacePlaceholders(content: string, context: Record<string, unknown>): string {
  return content.replace(/\{\{\.([^}]+)\}\}|\$\{([^}]+)\}/g, (match: string, first: string, second: string) => {
    const key = first || second
    let value: unknown = context
    for (const part of key.split('.')) {
      if (!value || typeof value !== 'object') return match
      value = (value as Record<string, unknown>)[part]
    }
    return value == null ? match : String(value)
  })
}
