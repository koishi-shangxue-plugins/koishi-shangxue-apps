import { onBeforeUnmount, ref } from 'vue'
import { i18n } from '../main'
import { MsgBodyFuns as ViewFuns } from '../function/model/msg-body'
import { parseSatoriMarkup } from '../function/satori-model'
import { Logger, LogType } from '../function/base'
import { sendStatEvent } from '../function/utils/appUtil'
import { linkView } from '../function/utils/linkViewUtil'
import { backend } from '../runtime/backend'

export function useMessageText(data: { message_id: string | number; message: { text?: string }[] }, type?: 'body' | 'merge') {
    const $t = i18n.global.t
    const controller = new AbortController()
    onBeforeUnmount(() => controller.abort())
    const linkViewStyle = ref('')
    const pageViewInfo = ref(undefined as { [key: string]: any } | undefined)
    const gotLink = ref(false)
    const textIndex = ref<Record<number, string>>({})

    async function parseText(index: number) {

        let text = data.message[index].text ?? ''

        const logger = new Logger()
        if (/(?:<(?:\/?)(?:p|br|i18n|a|text|sharp)(?:\s|\/|>))/i.test(text)) {
            text = renderSatoriMarkupText(text)
        } else {
            text = ViewFuns.parseText(text)
        }
        const filtedText = text.replace(/(.)(\1{10,})/g, '$1<span style="opacity:0.7;margin-right:10px;">...</span>')
        if(filtedText != text) {
            const style = 'display:block;margin-top:10px;opacity:0.7;cursor:pointer;'
            text = filtedText + '<a style="' + style +'" data-raw="' + text + '" onclick="this.parentNode.innerText = this.dataset.raw;return false;">' + $t('显示原始消息') + '</a>'
        }

        if(type == 'body') {
            textIndex.value[index] = text
            return
        }

        const reg = /(http|https):\/\/[\w\-_]+(\.[\w\-_]+)+([\w\-.,@?^=%&:/~+#]*[\w\-@?^=%&/~+#])?/gi
        text = text.replaceAll(reg, '<a href="" data-link="$&" onclick="return false">$&</a>')
        const linkList = text.match(reg)
        if (linkList !== null && !gotLink.value) {
            gotLink.value = true
            void Promise.resolve().then(async () => {
                if (controller.signal.aborted) return
                const fistLink = linkList[0]
                let protocol = ''
                let domain = ''
                try {
                    protocol = new URL(fistLink).protocol + '//'
                    domain = new URL(fistLink).hostname
                } catch (ignore) {
                    // ignore
                }
                sendStatEvent('link_view', { domain: domain })

                let linkData: Record<string, unknown> | undefined
                let finaLink = fistLink
                try {
                    finaLink = await backend.call('Onebot', 'sys:getFinalRedirectUrl', true, fistLink)
                    if(!finaLink) {
                        finaLink = fistLink
                    }
                } catch(_) { /**/ }
                const showLinkList = {
                    bilibili: ['bilibili.com', 'b23.tv', 'bili2233.cn', 'acg.tv'],
                    music163: ['music.163.com', '163cn.tv'],
                }
                for (const key of Object.keys(showLinkList) as (keyof typeof showLinkList)[]) {
                    if (showLinkList[key].some((item: string) => finaLink.includes(item))) {
                        linkData = await linkView[key](finaLink)
                    }
                }
                if(!linkData) {
                    if (!backend.isWeb()) {
                        let html = await backend.call('Onebot', 'sys:getHtml', true, finaLink)
                        if(html) {
                            const headEnd = html.indexOf('</head>')
                            html = html.slice(0, headEnd)
                            const ogRegex = /<meta\s+property="og:([^"]+)"\s+content="([^"]+)"\s*\/?>/g
                            const ogTags = {} as {[key: string]: string}
                            let match: string[] | null
                            while ((match = ogRegex.exec(html)) !== null) {
                                ogTags[`og:${match[1]}`] = match[2]
                            }
                            linkData = ogTags
                        }
                    } else {
                        const response = await fetch(`${import.meta.env.VITE_APP_LINK_VIEW}/${encodeURIComponent(fistLink)}`, { signal: controller.signal })
                        if(response.ok) {
                            const res = await response.json()
                            if (res.status === undefined && Object.keys(res).length > 0) {
                                linkData = res
                            }
                        }
                    }
                }

                logger.add(LogType.DEBUG, 'Link View: ', linkData)
                if (linkData && !controller.signal.aborted) {
                    loadLinkPreview(protocol + domain, linkData)
                }
            }).catch(error => {
                if (!controller.signal.aborted) logger.error(error, '获取链接预览失败')
            })
        }
        textIndex.value[index] = text
    }

    function loadLinkPreview(domain: string, res: any) {
        const logger = new Logger()
        logger.debug('获取链接预览成功: ' + res['og:title'])
        if(res != undefined) {
            if (res.type == undefined) {
                if(Object.keys(res).length > 0) {
                    let imgUrl = res['og:image']
                    if (imgUrl && !imgUrl.startsWith('http') && !imgUrl.startsWith('www')) {
                        imgUrl = new URL(imgUrl.startsWith('/') ? imgUrl : '/' + imgUrl, domain).toString()
                    }
                    const pageData = {
                        site: res['og:site_name'] === undefined ? '' : res['og:site_name'],
                        title: res['og:title'] === undefined ? '' : res['og:title'],
                        desc: res['og:description'] === undefined ? '' : res['og:description'],
                        img: imgUrl,
                        url: res['og:url'] || domain,
                    }
                    pageViewInfo.value = pageData
                }
            } else {
                pageViewInfo.value = res
            }
        }
    }

    function escapeHtmlText(value: string): string {
        return value
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;')
    }

    function renderSatoriMarkupText(source: string): string {
        return parseSatoriMarkup(source).map((segment) => {
            if (segment.type === 'i18n') {
                const path = String(segment.path || '[i18n]')
                const params = typeof segment.params === 'object' && segment.params !== null
                    ? segment.params as Record<string, unknown>
                    : {}
                return escapeHtmlText($t(path, params))
            }
            if (segment.type === 'text') {
                return escapeHtmlText(String(segment.text)).replace(/\n/g, '<br>')
            }
            return escapeHtmlText(String(segment.text || segment.path || ''))
        }).join('')
    }

    function linkViewPicFin() {
        const img = document.getElementById(
            data.message_id + '-linkview-img',
        ) as HTMLImageElement
        if (img !== null) {
            const w = img.naturalWidth
            const h = img.naturalHeight
            if (w > h) {
                linkViewStyle.value = 'large'
            }
        }
    }
    function linkViewPicErr() {
        if(pageViewInfo.value)
            pageViewInfo.value.img = undefined
    }

    return { linkViewStyle, pageViewInfo, textIndex, parseText, linkViewPicFin, linkViewPicErr }
}
