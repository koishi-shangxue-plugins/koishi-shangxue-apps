import { h } from 'koishi'
import { logInfo } from '../index'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readFile } from 'node:fs/promises'

function detectMimeFromBase64(base64: string, defaultMimeType: string): string {
  if (defaultMimeType.startsWith('image/')) {
    if (base64.startsWith('iVBORw0KGgo')) return 'image/png'
    if (base64.startsWith('/9j/')) return 'image/jpeg'
    if (base64.startsWith('R0lGOD')) return 'image/gif'
    if (base64.startsWith('UklGR')) return 'image/webp'
    if (base64.startsWith('Qk')) return 'image/bmp'
    return defaultMimeType
  }
  if (defaultMimeType.startsWith('audio/')) {
    if (base64.startsWith('IyFTSUxL')) return 'audio/amr'
    if (base64.startsWith('UklGR')) return 'audio/wav'
    if (base64.startsWith('T2dnUw')) return 'audio/ogg'
    if (base64.startsWith('SUQz') || base64.startsWith('//')) return 'audio/mpeg'
    return defaultMimeType
  }
  return defaultMimeType
}

function windowsPathToFileUrl(winPath: string): string {
  const normalized = winPath.replace(/\\/g, '/')
  const drive = normalized.slice(0, 2)
  const rest = normalized
    .slice(2)
    .split('/')
    .map(segment => encodeURIComponent(segment))
    .join('/')
  return `file:///${drive}${rest.startsWith('/') ? rest : `/${rest}`}`
}

/**
 * Normalizes OneBot media `file` / `url` values (`base64://`, `data:`, `http(s)://`, `file://`, or local paths)
 * into a URL format understood by Koishi & `@satorijs/adapter-qq`.
 */
export function normalizeMediaUrl(
  rawUrl: string | undefined | null,
  defaultMimeType: string,
  detectMime = true,
): string {
  if (!rawUrl || typeof rawUrl !== 'string') return ''
  const trimmed = rawUrl.trim()
  if (!trimmed) return ''

  if (trimmed.startsWith('base64://')) {
    const cleaned = trimmed.slice('base64://'.length).replace(/\s+/g, '')
    const mimeType = detectMime ? detectMimeFromBase64(cleaned, defaultMimeType) : defaultMimeType
    return `data:${mimeType};base64,${cleaned}`
  }

  if (trimmed.startsWith('data:')) {
    const base64Marker = ';base64,'
    const idx = trimmed.indexOf(base64Marker)
    if (idx !== -1) {
      const header = trimmed.slice(0, idx + base64Marker.length)
      const body = trimmed.slice(idx + base64Marker.length).replace(/\s+/g, '')
      return `${header}${body}`
    }
    return trimmed
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed
  }

  if (trimmed.startsWith('file://')) {
    // Normalize Windows paths such as `file://C:\foo\bar.png`, `file://C:/foo/bar.png`, or `file:///C:\foo\bar.png`
    const rest = trimmed.slice('file://'.length)
    if (/^[a-zA-Z]:[\\/]/.test(rest)) {
      return windowsPathToFileUrl(rest)
    }
    if (/^\/[a-zA-Z]:[\\/]/.test(rest) && rest.includes('\\')) {
      return windowsPathToFileUrl(rest.slice(1))
    }
    return trimmed
  }

  // Raw Windows drive path (e.g. `C:\path\to\file.png`)
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    return windowsPathToFileUrl(trimmed)
  }

  // POSIX absolute path (`/tmp/file.png`)
  if (trimmed.startsWith('/')) {
    try {
      return pathToFileURL(trimmed).href
    } catch {
      return trimmed
    }
  }

  return trimmed
}

const QQ_MARKDOWN_IMAGE_MAX_BYTES = 10 * 1024 * 1024
const QQ_MARKDOWN_ESCAPE_RE = /([\\`*_[\]~(#!>-])/g

export function escapeQQMarkdown(val: string): string {
  return val.replace(QQ_MARKDOWN_ESCAPE_RE, '\\$&')
}

export function detectImageMimeFromBuffer(bytes: Buffer): string | null {
  if (!bytes || bytes.length < 4) return null
  if (
    bytes.length >= 8
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
    && bytes[4] === 0x0d
    && bytes[5] === 0x0a
    && bytes[6] === 0x1a
    && bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.length >= 6) {
    const header6 = bytes.subarray(0, 6).toString('ascii')
    if (header6 === 'GIF87a' || header6 === 'GIF89a') {
      return 'image/gif'
    }
  }
  if (
    bytes.length >= 12
    && bytes.subarray(0, 4).toString('ascii') === 'RIFF'
    && bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp'
  }
  return null
}

/**
 * Checks whether the target QQ bot's `MessageEncoder` supports `koishi-plugin-adapter-qq-crack`'s
 * `<markdown>` + `data:image/...;base64,...` (`/v2/media-images`) rendering.
 * Standard `@satorijs/adapter-qq` ignores `<markdown>` elements and would otherwise emit
 * raw escaped text split across multiple messages.
 */
export function supportsQQMarkdownImageAdapter(bot: any): boolean {
  if (!bot || bot.platform !== 'qq') return false
  const encoderProto = bot.constructor?.MessageEncoder?.prototype
  if (encoderProto) {
    return typeof encoderProto.renderMarkdownDataImages === 'function'
      || typeof encoderProto.appendMarkdown === 'function'
  }
  return true
}

/**
 * Resolves a `data:image/...`, `file://...`, or `http(s)://...` image source into a clean
 * `data:image/<mime>;base64,...` URI compatible with `adapter-qq-crack`'s `/v2/media-images` uploader.
 */
export async function resolveImageToDataUri(src: string, ctx?: any): Promise<string | null> {
  if (typeof src !== 'string') return null
  const trimmed = src.trim()
  if (!trimmed) return null

  const dataMatch = /^data:image\/[\w.+-]+;base64,([\s\S]+)$/i.exec(trimmed)
  if (dataMatch) {
    const cleanedB64 = dataMatch[1].replace(/\s+/g, '')
    if (!cleanedB64 || !/^[A-Za-z0-9+/=]+$/.test(cleanedB64)) return null
    if (cleanedB64.length > Math.ceil(QQ_MARKDOWN_IMAGE_MAX_BYTES / 3) * 4) return null
    const bytes = Buffer.from(cleanedB64, 'base64')
    if (bytes.length === 0 || bytes.length > QQ_MARKDOWN_IMAGE_MAX_BYTES) return null
    const mime = detectImageMimeFromBuffer(bytes)
    if (!mime) return null
    return `data:${mime};base64,${cleanedB64}`
  }

  let bytes: Buffer | null = null
  try {
    if (/^file:\/\//i.test(trimmed)) {
      const localPath = fileURLToPath(trimmed)
      bytes = await readFile(localPath)
    } else if (/^https?:\/\//i.test(trimmed)) {
      if (ctx?.http && typeof ctx.http.file === 'function') {
        const file = await ctx.http.file(trimmed)
        if (file?.data) {
          bytes = Buffer.from(file.data)
        }
      }
      if (!bytes && typeof fetch === 'function') {
        const response = await fetch(trimmed, {
          signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(15_000)
            : undefined,
        })
        if (!response.ok) return null
        const contentLength = Number(response.headers.get('content-length') || 0)
        if (contentLength > QQ_MARKDOWN_IMAGE_MAX_BYTES) return null
        bytes = Buffer.from(await response.arrayBuffer())
      }
    }
  } catch (error) {
    logInfo(
      '[onebot:qq-markdown] Failed to read image source for Markdown conversion (%s): %s',
      trimmed.slice(0, 120),
      error instanceof Error ? error.message : String(error),
    )
    return null
  }

  if (!bytes || bytes.length === 0 || bytes.length > QQ_MARKDOWN_IMAGE_MAX_BYTES) {
    return null
  }
  const mime = detectImageMimeFromBuffer(bytes)
  if (!mime) {
    logInfo('[onebot:qq-markdown] Unsupported image format for QQ Markdown upload (%s)', trimmed.slice(0, 120))
    return null
  }
  return `data:${mime};base64,${bytes.toString('base64')}`
}

/**
 * Determines whether a mixed text+image message on `platform === 'qq'` requires native Markdown
 * to preserve the plugin's original element order in a single bubble:
 * - Single-image `[quote?, img, text...]` (image BEFORE text) is already rendered in exact order
 *   by QQ's native `msg_type: 7` (MEDIA) bubble, so it returns `false`.
 * - Text BEFORE image (e.g. `[text, img]`, `[text, img, text]`) or multi-image mixed with text
 *   cannot be rendered in original order by `msg_type: 7`, so it returns `true`.
 */
export function shouldUseQQMarkdownLayout(elements: any[]): boolean {
  if (!Array.isArray(elements) || elements.length < 2) return false

  let imageCount = 0
  let hasNonEmptyInline = false
  let sawInlineBeforeImage = false

  for (const el of elements) {
    if (!el || typeof el !== 'object') return false
    const type = el.type
    if (type === 'quote' || type === 'passive') {
      continue
    }
    if (type === 'img' || type === 'image') {
      const src = el.attrs?.src || el.attrs?.url
      if (typeof src !== 'string' || !src.trim()) return false
      imageCount++
    } else if (type === 'text') {
      const hasContent = String(el.attrs?.content ?? '').trim().length > 0
      if (hasContent) {
        hasNonEmptyInline = true
        if (imageCount === 0) {
          sawInlineBeforeImage = true
        }
      }
    } else if (type === 'at') {
      hasNonEmptyInline = true
      if (imageCount === 0) {
        sawInlineBeforeImage = true
      }
    } else if (type === 'br') {
      continue
    } else {
      return false
    }
  }

  if (imageCount === 0 || !hasNonEmptyInline) return false
  if (imageCount === 1 && !sawInlineBeforeImage) return false
  return true
}

/**
 * Converts a mixed text+image element array into `[...controlElements, h('markdown', children)]`
 * preserving the exact original element order, with images resolved to `data:image/...;base64,...`
 * URIs so `adapter-qq-crack` uploads them via `/v2/media-images` into a single `msg_type: 2` bubble.
 * Returns `null` if conversion is unnecessary or any image cannot be resolved.
 */
export async function buildQQMarkdownTextImageElements(
  elements: any[],
  ctx?: any,
): Promise<any[] | null> {
  if (!shouldUseQQMarkdownLayout(elements)) return null

  const controlElements: any[] = []
  const mdChildren: h[] = []
  let pendingText = ''
  let lastWasImage = false

  for (const el of elements) {
    const type = el.type
    if (type === 'quote' || type === 'passive') {
      controlElements.push(el)
      continue
    }

    if (type === 'text') {
      const normalized = String(el.attrs?.content ?? '').replace(/\r\n?/g, '\n')
      if (!normalized) continue
      const escaped = escapeQQMarkdown(normalized)
      if (lastWasImage && pendingText.length === 0 && !escaped.startsWith('\n')) {
        pendingText += '\n'
      }
      pendingText += escaped
      lastWasImage = false
      continue
    }

    if (type === 'br') {
      pendingText += '\n'
      lastWasImage = false
      continue
    }

    if (type === 'at') {
      const mention = el.attrs?.type === 'all'
        ? '@everyone'
        : (el.attrs?.id ? `<@${el.attrs.id}>` : '')
      if (!mention) continue
      if (lastWasImage && pendingText.length === 0) {
        pendingText += '\n'
      }
      pendingText += mention
      lastWasImage = false
      continue
    }

    if (type === 'img' || type === 'image') {
      const src = String(el.attrs?.src || el.attrs?.url || '')
      const dataUri = await resolveImageToDataUri(src, ctx)
      if (!dataUri) return null

      if (pendingText.length > 0) {
        if (!pendingText.endsWith('\n')) {
          pendingText += '\n'
        }
        mdChildren.push(h.text(pendingText))
        pendingText = ''
      } else if (lastWasImage) {
        mdChildren.push(h.text('\n'))
      }

      const imgAttrs: Record<string, any> = { src: dataUri }
      if (el.attrs?.alt) imgAttrs.alt = el.attrs.alt
      mdChildren.push(h('img', imgAttrs))
      lastWasImage = true
    }
  }

  if (pendingText.length > 0) {
    mdChildren.push(h.text(pendingText))
  }

  if (mdChildren.length === 0) return null
  return [...controlElements, h('markdown', mdChildren)]
}

/**
 * Both `@satorijs/adapter-qq` and `koishi-plugin-adapter-qq-crack` use an image-before-text
 * (`先图后文`) `QQMessageEncoder`: visiting an `<img>` flushes any preceding text as a separate
 * message. For single-image + text messages on `platform === 'qq'`, placing the image before
 * text (while preserving leading `quote`/`passive` control elements) lets QQ send both media
 * and text together in one single `msg_type: 7` message bubble.
 */
export function normalizeQQMediaTextElements(elements: any[]): any[] {
  if (!Array.isArray(elements) || elements.length < 2) return elements

  const controlElements: any[] = []
  const imageElements: any[] = []
  const inlineElements: any[] = []
  let sawTextBeforeImage = false

  for (const el of elements) {
    if (!el || typeof el !== 'object') return elements
    const type = el.type
    if (type === 'quote' || type === 'passive') {
      controlElements.push(el)
    } else if (type === 'img' || type === 'image') {
      imageElements.push(el)
    } else if (type === 'text' || type === 'br' || type === 'at' || type === 'face') {
      if (imageElements.length === 0) {
        const isEmptyText = type === 'text' && !String(el.attrs?.content ?? '').trim()
        if (!isEmptyText) {
          sawTextBeforeImage = true
        }
      }
      inlineElements.push(el)
    } else {
      return elements
    }
  }

  if (imageElements.length !== 1 || !sawTextBeforeImage) {
    return elements
  }

  const cleanedInline = inlineElements.map(el =>
    el.type === 'text'
      ? h.text(String(el.attrs?.content ?? ''))
      : el,
  )

  while (cleanedInline.length > 0) {
    const last = cleanedInline[cleanedInline.length - 1]
    if (last.type === 'br') {
      cleanedInline.pop()
    } else if (last.type === 'text') {
      const trimmed = String(last.attrs?.content ?? '').replace(/[\r\n]+$/, '')
      if (trimmed.length === 0) {
        cleanedInline.pop()
      } else {
        cleanedInline[cleanedInline.length - 1] = h.text(trimmed)
        break
      }
    } else {
      break
    }
  }

  if (cleanedInline.length === 0) {
    return elements
  }

  return [...controlElements, imageElements[0], ...cleanedInline]
}
