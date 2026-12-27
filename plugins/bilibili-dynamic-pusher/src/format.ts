import type { DynamicEventData, LiveEventData } from 'koishi-plugin-adapter-bilibili-dm'
import type { Config } from './index'

/**
 * 格式化动态消息
 */
export function formatDynamicMessage(data: DynamicEventData, config: Config): string {
  const { author, content, type } = data
  let message = ''

  message += `🔔 ${author.name} ${author.action || '发布了动态'}\n`
  message += `⏰ ${new Date(author.timestamp * 1000).toLocaleString()}\n`

  switch (type) {
    case 'DYNAMIC_TYPE_AV':
      if (content.video) {
        message += `🎬 ${content.video.title}\n`
        message += `🔗 ${content.video.url.startsWith("//") ? "https:" + content.video.url : content.video.url}\n`
        if (content.video.desc && config.messageTemplate.showFullText) {
          const desc = content.video.desc.length > config.messageTemplate.textLimit
            ? content.video.desc.substring(0, config.messageTemplate.textLimit) + '...'
            : content.video.desc
          message += `📝 ${desc}\n`
        }
      }
      break

    case 'DYNAMIC_TYPE_DRAW':
      message += `🖼️ 发布了图片动态\n`
      if (content.images && content.images.length > 0) {
        message += `📷 包含 ${content.images.length} 张图片\n`
      }
      break

    case 'DYNAMIC_TYPE_ARTICLE':
      if (content.article) {
        message += `📄 ${content.article.title}\n`
        message += `🔗 ${content.article.url}\n`
        if (content.article.desc && config.messageTemplate.showFullText) {
          const desc = content.article.desc.length > config.messageTemplate.textLimit
            ? content.article.desc.substring(0, config.messageTemplate.textLimit) + '...'
            : content.article.desc
          message += `📝 ${desc}\n`
        }
      }
      break

    case 'DYNAMIC_TYPE_LIVE_RCMD':
      if (content.live) {
        message += `🔴 ${content.live.isLive ? '正在直播' : '直播预告'}\n`
        message += `📺 ${content.live.title}\n`
        message += `🔗 ${content.live.url}\n`
      }
      break

    case 'DYNAMIC_TYPE_FORWARD':
      message += `🔄 转发了动态\n`
      break
  }

  // 添加文字内容
  if (content.text && content.text.trim()) {
    const text = config.messageTemplate.showFullText
      ? content.text
      : content.text.length > config.messageTemplate.textLimit
        ? content.text.substring(0, config.messageTemplate.textLimit) + '...'
        : content.text
    message += `💬 ${text}\n`
  }

  return message.trim()
}

/**
 * 格式化直播消息
 */
export function formatLiveMessage(data: LiveEventData): string {
  const { user, room, type } = data
  let message = ''

  switch (type) {
    case 'live_start':
      message += `🔴 ${user.uname} 开始直播了！\n`
      message += `📺 ${room.title}\n`
      message += `🔗 ${room.jump_url}\n`
      message += `⏰ ${new Date(data.timestamp).toLocaleString()}`
      break

    case 'live_end':
      message += `⚫ ${user.uname} 结束了直播\n`
      message += `📺 ${room.title}\n`
      message += `⏰ ${new Date(data.timestamp).toLocaleString()}`
      break

    case 'live_update':
      message += `🔄 ${user.uname} 更新了直播信息\n`
      message += `📺 ${room.title}\n`
      message += `🔗 ${room.jump_url}\n`
      message += `⏰ ${new Date(data.timestamp).toLocaleString()}`
      break

    default:
      message += `📡 ${user.uname} 的直播状态发生变化\n`
      message += `📺 ${room.title}\n`
      message += `🔗 ${room.jump_url}\n`
      message += `⏰ ${new Date(data.timestamp).toLocaleString()}`
      break
  }

  return message.trim()
}
