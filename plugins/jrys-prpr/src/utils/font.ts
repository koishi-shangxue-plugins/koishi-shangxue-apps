import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import type { Context, Logger } from 'koishi'
import type { Config } from '../types'
import { localFontPath } from '../constants'

const defaultFontName = '千图马克手写体lite'
const fonts = new WeakMap<Context, () => Promise<string>>()

export async function initializeFont(ctx: Context, logger: Logger) {
  const controller = new AbortController()
  let pending: Promise<string> | undefined
  // 首次使用时异步加载，复用整个字体 URL，失败后可重试。
  fonts.set(ctx, () => pending ??= readFile(localFontPath, {
    encoding: 'base64', signal: controller.signal,
  }).then(data => 'data:font/ttf;base64,' + data).catch(error => {
    pending = undefined
    throw error
  }))
  ctx.on('dispose', () => {
    controller.abort()
    fonts.delete(ctx)
    pending = undefined
  })

  if (!ctx.glyph) return
  try {
    const loaded = await ctx.glyph.checkFont(defaultFontName, pathToFileURL(localFontPath).href)
    if (!loaded && !controller.signal.aborted) logger.warn('内置字体注册失败，将使用本地字体')
  } catch (error) {
    if (!controller.signal.aborted) logger.warn('加载 glyph 字体失败，将使用本地字体', error)
  }
}

export function getFontFormatFromDataUrl(dataUrl: string): string {
  const mimeMatch = dataUrl.match(/^data:([^;,]+)/)
  if (!mimeMatch) return 'truetype'
  const mime = mimeMatch[1].toLowerCase()
  if (mime.includes('woff2')) return 'woff2'
  if (mime.includes('woff')) return 'woff'
  if (mime.includes('otf') || mime.includes('opentype')) return 'opentype'
  if (mime.includes('collection') || mime.includes('ttc')) return 'collection'
  return 'truetype' // 默认 TTF
}

export async function getFontDataUrl(ctx: Context, config: Config, logInfo: (...args: unknown[]) => void) {
  const local = fonts.get(ctx)
  if (!local) throw new Error('运势字体服务已停止')
  if (ctx.glyph) {
    const selectedFont = config.HTML_setting.font || defaultFontName
    const fontDataUrl = ctx.glyph.getFontDataUrl(selectedFont)
    if (fontDataUrl) {
      logInfo('使用 glyph 字体', selectedFont)
      return { fontDataUrl, selectedFont }
    }
  }
  logInfo('使用本地字体', defaultFontName)
  return { fontDataUrl: await local(), selectedFont: defaultFontName }
}
