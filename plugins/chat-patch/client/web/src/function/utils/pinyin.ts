import { isDebugMode } from '../debug'

export type PinYinData = {
    main: string[]
    short: string[]
    readings?: string[][]
}

type PinyinModule = typeof import('pinyin-pro')

let pinyinModule: PinyinModule | null = null
let pinyinLoadPromise: Promise<boolean> | null = null

function createEmptyPinyinData(): PinYinData {
    return {
        main: [],
        short: [],
    }
}

export function isPinyinReady() {
    return pinyinModule !== null
}

export function ensurePinyinLoaded(): Promise<boolean> {
    if (pinyinModule) return Promise.resolve(true)
    if (pinyinLoadPromise) return pinyinLoadPromise

    pinyinLoadPromise = import('pinyin-pro')
        .then((mod) => {
            pinyinModule = mod
            return true
        })
        .catch((error: unknown) => {
            if (isDebugMode()) console.warn('本地拼音库加载失败:', error)
            pinyinLoadPromise = null
            return false
        })

    return pinyinLoadPromise
}

export function getPinyin(name: string): PinYinData {
    if (!pinyinModule) return createEmptyPinyinData()

    try {
        // 多音字只保留各字读音，避免在联系人加载时枚举所有组合。
        const readings = pinyinModule.polyphonic(name.toLowerCase(), { type: 'array', toneType: 'none' })
        return {
            main: [readings.map(([py]) => py).join('')],
            short: [readings.map(([py]) => py[0]).join('')],
            ...(readings.some(options => options.length > 1) && { readings }),
        }
    } catch (error) {
        if (isDebugMode()) console.warn('拼音转换失败:', error)
        return createEmptyPinyinData()
    }
}

export function matchPinyin(
    pinyinData: PinYinData,
    matchStr: string,
): boolean {
    const str = matchStr.toLowerCase()
    for (const py of pinyinData.main) {
        if (py.includes(str)) return true
    }
    for (const pyShort of pinyinData.short) {
        if (pyShort.includes(str)) return true
    }
    if (!pinyinData.readings) return false
    return matchesReadings(pinyinData.readings, str, false) || matchesReadings(pinyinData.readings, str, true)
}

// 只跟踪跨字匹配到的查询前缀长度，支持从任意音节中间开始搜索。
function matchesReadings(readings: string[][], query: string, initials: boolean) {
    let matched = new Set<number>()
    for (const options of readings) {
        const next = new Set<number>()
        for (const py of options) {
            const part = initials ? py[0] : py
            if (part.includes(query)) return true
            for (const offset of matched) {
                if (part.startsWith(query.slice(offset))) return true
                if (query.startsWith(part, offset)) next.add(offset + part.length)
            }
            for (let i = 0; i < part.length; i++) {
                if (query.startsWith(part.slice(i))) next.add(part.length - i)
            }
        }
        matched = next
    }
    return false
}
