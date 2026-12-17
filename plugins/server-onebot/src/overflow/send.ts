import { Universal, type Context, type h } from 'koishi'
import { requireBot } from '../bot-finder'
import { logInfo } from '../index'
import type { TextImageLayout } from '../types'
import { Route } from './ids'
import { defaultPassiveReplyCache, PassiveReplyCache } from './passive-reply-cache'
import { buildMarkdownTextImageElements, normalizeMediaTextElements, supportsMarkdownImageAdapter } from './media'

interface SendOptions {
  autoPassiveReply?: boolean
  passiveReplyCache?: PassiveReplyCache
  textImageLayout?: TextImageLayout
}

export async function sendToRoute(ctx: Context, route: Route, elements: h[], options: SendOptions = {}) {
  const bot = requireBot(ctx, route)
  const cache = options.passiveReplyCache ?? defaultPassiveReplyCache
  const quote = elements.find(el => el.type === 'quote')
  const entry = quote
    ? cache.getByMessageId(route, String(quote.attrs.id))
    : options.autoPassiveReply !== false && cache.getLatest(route)
  let session = entry?.session
  // Satori encoders take the channel type from options.session even on proactive sends.
  if (!session && route.isDirect && route.channelId && bot.session) {
    session = bot.session({
      channel: { id: route.channelId, type: Universal.Channel.Type.DIRECT },
      user: { id: route.userId },
    })
  }
  const sendOptions = session ? { session } : undefined

  // An observed direct channel can differ from both the user ID and the guild ID.
  const dispatch = (payload: h[]) => {
    if (route.isDirect && !route.channelId) {
      return bot.sendPrivateMessage(route.userId, payload, route.guildId || undefined, sendOptions)
    }
    if (!route.channelId) throw new Error('Missing Satori channel')
    const referrer = session?.event?.referrer ?? (route.isDirect ? undefined : route.guildId || undefined)
    return bot.sendMessage(route.channelId, payload, referrer, sendOptions)
  }

  if (options.textImageLayout === 'markdown' && supportsMarkdownImageAdapter(bot)) {
    const markdown = await buildMarkdownTextImageElements(elements, ctx)
    if (markdown) {
      try {
        const result = await dispatch(markdown)
        if (result?.length) return result
      } catch (error) {
        logInfo('Markdown delivery failed, using media layout: %s', error)
      }
    }
  }
  const imageFirst = options.textImageLayout === 'media' || options.textImageLayout === 'markdown'
  return dispatch(imageFirst ? normalizeMediaTextElements(elements) : elements)
}
