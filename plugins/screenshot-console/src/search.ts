export type MarketPackage = {
  name: string
  keywords: string[]
  descriptions: string[]
  emails: string[]
  shortname: string
  version: string
  updatedAt: string
  createdAt: string
  publishTime: number
  downloads: number
  rating: number
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function getDescriptions(packageData: Record<string, unknown>, object: Record<string, unknown>) {
  const manifest = object.manifest as Record<string, unknown> | undefined
  const packageDescription = typeof packageData?.description === 'string' ? packageData.description : ''
  const descriptions = manifest?.description as Record<string, unknown> | undefined
  const manifestDescriptions = descriptions
    ? Object.values(descriptions).filter((item): item is string => typeof item === 'string')
    : []
  return [...new Set([packageDescription, ...manifestDescriptions].filter(Boolean))]
}

function getStringArray(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function getEmailArray(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.flatMap(item => {
    if (!item || typeof item !== 'object' || !('email' in item) || typeof item.email !== 'string') return []
    return [item.email]
  })
}

function parseObject(object: Record<string, unknown>): MarketPackage | null {
  const packageData = object.package as Record<string, unknown> | undefined
  if (!packageData || typeof packageData.name !== 'string') return null

  const updatedAt = typeof object.updatedAt === 'string' ? object.updatedAt : ''
  const createdAt = typeof object.createdAt === 'string' ? object.createdAt : ''
  const date = typeof packageData.date === 'string' ? packageData.date : ''
  const publishTime = typeof packageData.publish_time === 'number'
    ? packageData.publish_time
    : Date.parse(updatedAt || date) || 0

  return {
    name: packageData.name,
    keywords: getStringArray(packageData.keywords),
    descriptions: getDescriptions(packageData, object),
    emails: getEmailArray(packageData.maintainers),
    shortname: typeof object.shortname === 'string' ? object.shortname : '',
    version: typeof packageData.version === 'string' ? packageData.version : '',
    updatedAt: updatedAt || date,
    createdAt,
    publishTime,
    downloads: getDownloads(object),
    rating: getNumber(object, 'rating'),
  }
}

function getNumber(object: Record<string, unknown>, key: string) {
  const value = object[key]
  return typeof value === 'number' ? value : 0
}

function getDownloads(object: Record<string, unknown>) {
  const downloads = object.downloads
  if (!downloads || typeof downloads !== 'object') return 0
  const lastMonth = (downloads as Record<string, unknown>).lastMonth
  return typeof lastMonth === 'number' ? lastMonth : 0
}

function findObjectEnd(text: string, start: number) {
  let depth = 0
  let quoted = false
  let escaped = false
  for (let index = start; index < text.length; index++) {
    const character = text[index]
    if (quoted) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') quoted = false
      continue
    }
    if (character === '"') {
      quoted = true
      continue
    }
    if (character === '{') depth++
    else if (character === '}' && --depth === 0) return index + 1
  }
  return -1
}

function findPropertyObject(text: string, property: string) {
  const propertyIndex = text.indexOf(`"${property}"`)
  if (propertyIndex < 0) return null
  const objectStart = text.indexOf('{', propertyIndex)
  if (objectStart < 0) return null
  const objectEnd = findObjectEnd(text, objectStart)
  return objectEnd < 0 ? null : text.slice(objectStart, objectEnd)
}

function parsePackageObject(objectText: string) {
  const packageText = findPropertyObject(objectText, 'package')
  if (!packageText) return null
  try {
    const packageData = JSON.parse(packageText) as Record<string, unknown>
    const object = {
      package: packageData,
      manifest: findPropertyObject(objectText, 'manifest')
        ? JSON.parse(findPropertyObject(objectText, 'manifest') as string) as Record<string, unknown>
        : undefined,
      shortname: readStringProperty(objectText, 'shortname'),
      updatedAt: readStringProperty(objectText, 'updatedAt'),
      createdAt: readStringProperty(objectText, 'createdAt'),
      downloads: readProperty(objectText, 'downloads'),
      rating: readNumberProperty(objectText, 'rating'),
    } as Record<string, unknown>
    return parseObject(object)
  } catch {
    return null
  }
}

function readStringProperty(text: string, property: string) {
  const match = text.match(new RegExp(`"${escapeRegExp(property)}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`))
  if (!match) return ''
  try {
    return JSON.parse(`"${match[1]}"`) as string
  } catch {
    return ''
  }
}

function readNumberProperty(text: string, property: string) {
  const match = text.match(new RegExp(`"${escapeRegExp(property)}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`))
  return match ? Number(match[1]) : 0
}

function readProperty(text: string, property: string) {
  const propertyIndex = text.indexOf(`"${property}"`)
  if (propertyIndex < 0) return undefined
  const objectStart = text.indexOf('{', propertyIndex)
  if (objectStart < 0) return undefined
  const objectEnd = findObjectEnd(text, objectStart)
  if (objectEnd < 0) return undefined
  try {
    return JSON.parse(text.slice(objectStart, objectEnd)) as Record<string, unknown>
  } catch {
    return undefined
  }
}

export function parseRegistry(text: string) {
  const results: MarketPackage[] = []
  const objectsIndex = text.indexOf('"objects"')
  const arrayStart = text.indexOf('[', objectsIndex)
  if (objectsIndex < 0 || arrayStart < 0) return results

  // 按 objects 数组中的顶层对象逐个处理，避免把整个索引反序列化。
  for (let index = arrayStart + 1; index < text.length;) {
    while (/\s|,/.test(text[index] || '')) index++
    if (text[index] !== '{') break
    const objectEnd = findObjectEnd(text, index)
    if (objectEnd < 0) break
    const objectText = text.slice(index, objectEnd)
    const item = parsePackageObject(objectText)
    if (item) results.push(item)
    index = objectEnd
  }
  return results
}

function getSearchText(item: MarketPackage) {
  return [item.name, item.shortname, ...item.keywords, ...item.descriptions, ...item.emails]
}


export function searchRegistry(items: MarketPackage[], regexes: RegExp[]) {
  // 每次返回独立数组，避免不同用户排序时改变缓存。
  return items.filter(item => {
    const values = getSearchText(item)
    return regexes.every(regex => values.some(value => regex.test(value)))
  })
}
