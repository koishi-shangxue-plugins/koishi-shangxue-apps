import type { Context, Session } from 'koishi'
import type { Config, JrysData } from '../types'
import { bufferToDataUrl } from './image'
import { generateFortuneHTML } from './render'

async function waitForCaptureReady(page: Awaited<ReturnType<NonNullable<Context['puppeteer']>['page']>>): Promise<void> {
  await page.evaluate(async () => {
    if ('fonts' in document) {
      await document.fonts.ready.catch(() => {})
    }

    const imageTasks = Array.from(document.images, (img) => {
      if (img.complete) return Promise.resolve()
      return new Promise<void>((resolve) => {
        img.addEventListener('load', () => resolve(), { once: true })
        img.addEventListener('error', () => resolve(), { once: true })
      })
    })

    await Promise.all(imageTasks)
  })
}

export async function renderFortuneCardImage(
  ctx: Context,
  session: Session,
  config: Config,
  dJson: JrysData,
  backgroundBuffer: Buffer,
  backgroundMimeType: string,
  logInfo: (...args: unknown[]) => void,
  now: Date,
): Promise<Buffer> {
  if (!ctx.puppeteer) {
    throw new Error('puppeteer service not available')
  }

  const backgroundDataUrl = bufferToDataUrl(backgroundBuffer, backgroundMimeType)
  const html = await generateFortuneHTML(ctx, session, config, dJson, backgroundDataUrl, logInfo, now)

  if (!ctx.scope.isActive) throw new Error('插件已停用')
  const page = await ctx.puppeteer.page()
  if (!ctx.scope.isActive) {
    await page.close()
    throw new Error('插件已停用')
  }
  const release = ctx.on('dispose', () => page.close().catch(() => {}))
  try {
    await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 })
    await page.setContent(html, { waitUntil: 'load' })
    await waitForCaptureReady(page)
    return await page.screenshot({ type: 'png' })
  } finally {
    release()
    if (!page.isClosed()) await page.close().catch(() => {})
  }
}
