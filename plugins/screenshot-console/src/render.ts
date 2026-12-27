import { Context, h } from 'koishi'
import type { ColorTheme } from './index'
import type { MarketPackage } from './search'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
const htmlTemplate = readFileSync(resolve(__dirname, '../src/templates/market-result.html'), 'utf8')
const [rowTemplate, emptyTemplate] = readFileSync(resolve(__dirname, '../src/templates/market-item.html'), 'utf8').split('<!--EMPTY-->')

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] || character)
}

function renderResults(items: MarketPackage[], theme: ColorTheme) {
  const visibleItems = items.slice(0, 21)
  const columns = visibleItems.length <= 7 ? 1 : visibleItems.length <= 14 ? 2 : 3
  const results = visibleItems.map((item, index) => {
    const values: Record<string, string> = {
      index: String(index + 1),
      name: escapeHtml(getShortName(item.name)),
      rating: item.rating.toFixed(2),
      version: escapeHtml(item.version || '未知'),
      downloads: formatCount(item.downloads),
    }
    return rowTemplate.replace(/{{(\w+)}}/g, (_, key: string) => values[key])
  }).join('')
  return htmlTemplate
    .replace('__THEME__', theme)
    .replace('__COLUMNS__', String(columns))
    .replace('<!--RESULTS-->', () => results || emptyTemplate)
}

function formatCount(value: number) {
  return new Intl.NumberFormat('zh-CN').format(value)
}

function getShortName(name: string) {
  const scopedPrefix = name.match(/^(@[^/]+)\/koishi-plugin-(.+)$/)
  if (scopedPrefix) return `${scopedPrefix[1]}/${scopedPrefix[2]}`
  return name.replace(/^koishi-plugin-/, '')
}

export async function screenshot(ctx: Context, packages: MarketPackage[], theme: ColorTheme) {
  const page = await ctx.puppeteer.page()
  try {
    await page.setViewport({ width: 1000, height: 900, deviceScaleFactor: 1 })
    await page.setContent(renderResults(packages, theme), { waitUntil: 'load' })
    const result = await page.$('#result-root')
    if (!result) return '搜索失败。'
    const image = await result.screenshot({ captureBeyondViewport: false })
    if (ctx.scope.isActive) return h.image(image, 'image/png')
  } finally {
    await page.close().catch(() => { })
  }
}
