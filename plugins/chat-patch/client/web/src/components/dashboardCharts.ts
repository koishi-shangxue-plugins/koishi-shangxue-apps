import type { i18n } from '../main'

export function createDashboardCharts($t: typeof i18n.global.t) {
    const buttonTypes: Record<string, string> = {
        'touch_randomly': '彩蛋按钮',
        'visit_github': 'GitHub 按钮',
        'visit_blog': '博客按钮',
    }

    /**
     * 合并同名项并降序排序
     */
    function mergeAndSort(pieData: Array<{ name: string, value: number }>) {
        const mergedData: Record<string, number> = {}
        for (const item of pieData) {
            if (mergedData[item.name]) {
                mergedData[item.name] += item.value
            } else {
                mergedData[item.name] = item.value
            }
        }
        const result = Object.keys(mergedData).map(name => ({
            name,
            value: mergedData[name]
        }))
        result.sort((a, b) => b.value - a.value)
        return result
    }

    function buildSunburstOption(metric: string, pieData: Array<{ name: string, value: number }>, colorCard: string, colorFont: string) {
        const sunburstData = getSunburstData(metric, pieData)
        if (!sunburstData || sunburstData.length === 0) {
            return null
        }

        return {
            tooltip: {
                trigger: 'item',
                backgroundColor: colorCard,
                textStyle: {
                    color: colorFont
                },
                formatter: (params: any) => {
                    const treePath = params.treePathInfo || []
                    const visiblePath = treePath.slice(1)
                    const path = visiblePath.map((item: any) => item.name).join(' ')

                    const toPercent = (part: number, whole: number) => {
                        if (!whole || whole <= 0) return '0.00%'
                        return `${((part / whole) * 100).toFixed(2)}%`
                    }

                    const rootValue = Number(treePath[0]?.value || params.value || 0)
                    const levelLines = visiblePath.map((node: any, index: number) => {
                        const currentValue = Number(node.value || 0)
                        const parentValue = Number(treePath[index]?.value || rootValue)
                        const parentPercent = toPercent(currentValue, parentValue)
                        const totalPercent = toPercent(currentValue, rootValue)
                        return `${node.name}: ${parentPercent} (${$t('全局')} ${totalPercent})`
                    })

                    return `${params.marker} ${path}<br/>${$t('数值')}: ${params.value}<br/>${levelLines.join('<br/>')}`
                }
            },
            series: [
                {
                    type: 'sunburst',
                    radius: ['20%', '90%'],
                    itemStyle: {
                        borderWidth: 3,
                        borderRadius: 7,
                        borderColor: colorCard
                    },
                    label: {
                        show: false
                    },
                    emphasis: {
                        focus: 'series'
                    },
                    data: sunburstData
                }
            ]
        }
    }

    function buildShowQedHistogramOption(pieData: Array<{ name: string, value: number }>, colorCard: string, colorFont: string, colorMainRaw: string) {
        const attempts = pieData
            .map(item => Number(item.name))
            .filter(item => !isNaN(item) && item > 0)
        const maxAttempt = attempts.length > 0 ? Math.max(...attempts) : 0
        if (maxAttempt <= 0) {
            return null
        }

        const bucketSize = 150
        const bucketCount = Math.ceil(maxAttempt / bucketSize)
        const bucketMap: Record<string, number> = {}
        const labels: string[] = []
        for (let i = 0; i < bucketCount; i++) {
            const start = i * bucketSize + 1
            const end = (i + 1) * bucketSize
            const label = `${start}-${end}`
            labels.push(label)
            bucketMap[label] = 0
        }

        for (const item of pieData) {
            const attempt = Number(item.name)
            if (isNaN(attempt) || attempt <= 0) continue
            const bucketIndex = Math.floor((attempt - 1) / bucketSize)
            const label = labels[bucketIndex]
            if (!label) continue
            bucketMap[label] += Number(item.value || 0)
        }

        const activeLabels = labels.filter(label => bucketMap[label] > 0)
        const points = activeLabels.map(label => [label, bucketMap[label]])

        if (activeLabels.length === 0) {
            return null
        }

        return {
            tooltip: {
                trigger: 'item',
                backgroundColor: colorCard,
                textStyle: {
                    color: colorFont
                },
                formatter: (params: any) => {
                    const label = activeLabels[params.dataIndex] || params.name
                    return `${params.marker} ${$t('尝试区间')}: ${label}<br/>${$t('出现次数')}: ${params.value}`
                }
            },
            polar: {
                radius: ['20%', '80%']
            },
            angleAxis: {
                type: 'category',
                data: activeLabels,
                startAngle: 90,
                axisLine: {
                    show: false
                },
                axisTick: {
                    show: false
                },
                axisLabel: {
                    show: false
                },
                nameTextStyle: {
                    color: colorFont
                }
            },
            radiusAxis: {
                type: 'value',
                name: $t('触发尝试次数'),
                minInterval: 1,
                nameTextStyle: {
                    color: colorFont
                },
                axisLabel: {
                    color: colorFont,
                    formatter: (value: number) => `${Math.round(value)}`
                }
            },
            series: [
                {
                    type: 'bar',
                    coordinateSystem: 'polar',
                    roundCap: true,
                    barMaxWidth: 28,
                    itemStyle: {
                        color: colorMainRaw,
                        borderRadius: 6
                    },
                    data: points.map(point => point[1])
                }
            ]
        }
    }

    function getSunburstData(metric: string, pieData: Array<{ name: string, value: number }>) {
        if (metric.indexOf('os_version') == 0) {
            return buildOsVersionSunburstData(pieData)
        }
        if (metric.indexOf('app_version') == 0) {
            return buildVersionSunburstData(pieData, 'app')
        }
        if (metric.indexOf('bot_version') == 0) {
            return buildVersionSunburstData(pieData, 'bot')
        }
        return []
    }

    function buildOsVersionSunburstData(pieData: Array<{ name: string, value: number }>) {
        const tree: Record<string, Record<string, number>> = {}
        const appleSystems = new Set(['macOS', 'iPadOS', 'iOS'])

        for (const item of pieData) {
            const parsed = parseOsVersionNode(item.name)
            const rawSystemName = parsed.systemName
            const systemName = appleSystems.has(rawSystemName) ? `apple/${rawSystemName}` : rawSystemName
            const version = parsed.version

            if (!tree[systemName]) {
                tree[systemName] = {}
            }
            tree[systemName][version] = (tree[systemName][version] || 0) + item.value
        }

        const result: Array<{ name: string, children: any[] }> = []
        const appleChildren: Array<{ name: string, children: any[] }> = []

        for (const systemName of Object.keys(tree)) {
            const children = Object.keys(tree[systemName]).map(version => ({
                name: version,
                value: tree[systemName][version]
            }))
            children.sort((a, b) => b.value - a.value)

            if (systemName.startsWith('apple/')) {
                appleChildren.push({
                    name: systemName.replace('apple/', ''),
                    children
                })
            } else {
                result.push({
                    name: systemName,
                    children
                })
            }
        }

        if (appleChildren.length > 0) {
            appleChildren.sort((a, b) => {
                const aValue = a.children.reduce((sum, child) => sum + child.value, 0)
                const bValue = b.children.reduce((sum, child) => sum + child.value, 0)
                return bValue - aValue
            })
            result.push({
                name: 'apple',
                children: appleChildren
            })
        }

        result.sort((a, b) => {
            const aValue = a.children.reduce((sum, child) => sum + child.value, 0)
            const bValue = b.children.reduce((sum, child) => sum + child.value, 0)
            return bValue - aValue
        })
        return result
    }

    function buildVersionSunburstData(pieData: Array<{ name: string, value: number }>, type: 'app' | 'bot') {
        const tree: Record<string, Record<string, Record<string, number>>> = {}

        for (const item of pieData) {
            let parsed
            if (type === 'app') {
                parsed = parseAppVersionNode(item.name)
            } else {
                parsed = parseBotVersionNode(item.name)
            }

            const branch = parsed.branch
            const majorMinor = parsed.majorMinor
            const detail = parsed.detail

            if (!tree[branch]) {
                tree[branch] = {}
            }
            if (!tree[branch][majorMinor]) {
                tree[branch][majorMinor] = {}
            }
            tree[branch][majorMinor][detail] = (tree[branch][majorMinor][detail] || 0) + item.value
        }

        const result = Object.keys(tree).map(branch => ({
            name: branch,
            children: Object.keys(tree[branch]).map(majorMinor => ({
                name: majorMinor,
                children: Object.keys(tree[branch][majorMinor]).map(detail => ({
                    name: detail,
                    value: tree[branch][majorMinor][detail]
                })).sort((a, b) => b.value - a.value)
            }))
        }))

        result.sort((a, b) => {
            const sumNode = (node: any): number => {
                if (node.value) return node.value
                if (!node.children) return 0
                return node.children.reduce((sum: number, child: any) => sum + sumNode(child), 0)
            }
            return sumNode(b) - sumNode(a)
        })

        return result
    }

    function parseOsVersionNode(rawName: string) {
        const raw = (rawName || '').trim()
        if (!raw) {
            return {
                systemName: $t('未知'),
                version: $t('未知')
            }
        }

        if (raw.includes('(Web)')) {
            return {
                systemName: 'Web',
                version: 'Web'
            }
        }

        const parts = raw.split(/\s+/)
        if (parts.length >= 2) {
            return {
                systemName: parts[0],
                version: parts[1]
            }
        }

        return {
            systemName: raw,
            version: $t('未知')
        }
    }

    function parseAppVersionNode(rawName: string) {
        const raw = (rawName || '').trim()
        const segs = raw.split(',').map(seg => seg.trim()).filter(Boolean)
        const versionRaw = segs[1] || ''
        const versionLower = versionRaw.toLowerCase()
        const branchRaw = segs[0] || $t('未知')
        const branch = versionLower.includes('pre') ? 'pre' : branchRaw
        const versionInfo = extractVersionGroups(versionRaw)
        return {
            branch,
            majorMinor: versionInfo.majorMinor,
            detail: versionInfo.detail
        }
    }

    function parseBotVersionNode(rawName: string) {
        const raw = (rawName || '').trim()
        const segs = raw.split(',').map(seg => seg.trim()).filter(Boolean)
        const branch = segs[0] || $t('未知')
        const versionRaw = segs[1] || segs[0] || ''
        const versionInfo = extractVersionGroups(versionRaw)
        return {
            branch,
            majorMinor: versionInfo.majorMinor,
            detail: versionInfo.detail
        }
    }

    function extractVersionGroups(rawVersion: string) {
        const cleaned = (rawVersion || '').replace(/^v/i, '')
        const matched = cleaned.match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?(.+)?/) || []

        if (!matched[1]) {
            const unknown = $t('未知')
            return {
                majorMinor: unknown,
                detail: unknown
            }
        }

        const major = matched[1]
        const minorNum = matched[2] || '0'
        const patchNum = matched[3] || '0'
        const suffix = (matched[4] || '').trim()
        const detail = `${patchNum}${suffix}`

        return {
            majorMinor: `${major}.${minorNum}`,
            detail
        }
    }

    /**
     * 处理系统架构数据
     */
    function processOsArch(pieData: Array<{ name: string, value: number }>) {
        return mergeAndSort(pieData.map(item => {
            let name = item.name
            if (name === 'x86_64') {
                name = 'x64'
            } else if (name === 'arm64') {
                name = 'aarch64'
            }
            return { value: item.value, name }
        }))
    }

    /**
     * 处理触发按钮数据
     */
    function processClickStatistics(pieData: Array<{ name: string, value: number }>) {
        return mergeAndSort(pieData.map(item => {
            let name = item.name
            if (buttonTypes[name]) {
                name = $t(buttonTypes[name])
            }
            return { value: item.value, name }
        }))
    }

    return { buildSunburstOption, buildShowQedHistogramOption, processOsArch, processClickStatistics }
}
