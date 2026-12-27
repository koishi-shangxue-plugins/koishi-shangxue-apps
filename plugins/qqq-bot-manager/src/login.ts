import { Context, h } from 'koishi'
import type { Config, Logs } from './index'
import type { Markdown } from './markdown'
import { Logins } from './state'
import { fetchData } from './request'

export interface QRCode {
    generateQRCode(url: string, type: 'Text'): Promise<string>
}

interface LoginLink {
    data?: { QrCode?: string }
    message?: string
}

interface Verification {
    code: number
    message?: string
    data?: { data?: { uin: string, developerId: string, ticket: string, appId: string } }
}

export function registerLogin(ctx: Context & { qrcode?: QRCode }, config: Config, logins: Logins, markdown: Markdown, logs: Logs) {
    const prefix = `commands.${config.logincommandName}.messages.`
    const headers = { 'Content-Type': 'application/json' }
    ctx.command(config.commandName).action(async ({ session }) => {
        if (config.rawmarkdown) await markdown.menu(session)
        else await session.execute(config.commandName + ' -h')
    })

    ctx.command(config.commandName + '.' + config.logincommandName).action(async ({ session }) => {
        if (config.onlysessiondirect && !session.isDirect) return '请在私聊中使用此指令'
        if (logins.get(session)?.account) return session.text(prefix + (config.rawmarkdown ? 'loginSuccess2' : 'loginSuccess'))
        const entry = logins.start(session)
        if (!entry) {
            const text = session.text(prefix + 'loginInProgress', [config.commandName + ' ' + config.cancellogincommandName])
            if (!config.rawmarkdown) return text
            await markdown.progress(session, text)
            return
        }

        const { signal } = entry.controller
        const expires = Number.isFinite(config.expireTimeSec) ? Math.min(2147483, Math.max(1, config.expireTimeSec)) : 180
        const interval = Number.isFinite(config.resolvetime) ? Math.max(1, config.resolvetime) * 1000 : 3000
        let timeout: (() => void) | undefined
        try {
            const response = await fetchData<LoginLink>(ctx, signal, 'https://q.qq.com/qrcode/create', headers, { type: '777' })
            if (signal.aborted) return
            const qrcode = response.data?.QrCode
            if (!qrcode) return session.text(prefix + 'loginerror', [response.message || '获取登录链接失败'])

            const deadline = Date.now() + expires * 1000
            // 超时中止正在进行的请求；取消或卸载时不再发送通知。
            timeout = ctx.setTimeout(() => entry.controller.abort(), expires * 1000)
            signal.addEventListener('abort', timeout, { once: true })
            const domain = config.QQQ ? 'Q.QQ.COM' : 'q.qq.com'
            const url = `https://${domain}/login/applist?client=qq&code=${qrcode}&ticket=null`
            if (config.qrcodeservice && ctx.qrcode) {
                const image = await ctx.qrcode.generateQRCode(url, 'Text')
                if (!signal.aborted) await session.send([h.text(session.text(prefix + 'loginplease', [expires, ''])), ...h.parse(image)])
            } else if (config.rawmarkdown) {
                await markdown.login(session, url)
            } else {
                await session.send(session.text(prefix + 'loginplease', [expires, url]))
            }

            logs.info('等待登录验证')
            while (!signal.aborted && Date.now() < deadline) {
                await logins.wait(entry, Math.min(interval, deadline - Date.now()))
                if (signal.aborted || Date.now() >= deadline) break
                const result = await fetchData<Verification>(ctx, signal, 'https://q.qq.com/qrcode/get', headers, { qrcode })
                if (signal.aborted || Date.now() >= deadline) break
                if (result.code === -1) continue
                const data = result.data?.data
                if (result.code !== 0 || result.message !== '授权成功' || !data?.uin || !data.developerId || !data.ticket || !data.appId) {
                    return session.text(prefix + 'loginerror', ['验证失败，请重试'])
                }
                entry.account = { uin: data.uin, quid: data.developerId, ticket: data.ticket, appid: data.appId }
                logs.info('登录验证成功')
                return session.text(prefix + (config.rawmarkdown ? 'loginSuccess2' : 'loginSuccess'))
            }
            if (entry === logins.get(session)) return session.text(prefix + 'logintimeout')
        } catch {
            if (entry !== logins.get(session)) return
            if (signal.aborted) return session.text(prefix + 'logintimeout')
            logs.error('登录过程中发生异常')
            return session.text(prefix + 'loginerror', ['请求失败，请稍后重试'])
        } finally {
            if (timeout) {
                signal.removeEventListener('abort', timeout)
                timeout()
            }
            if (!entry.account) logins.cancel(session, entry)
        }
    })

    ctx.command(config.commandName + '.' + config.cancellogincommandName).action(({ session }) => {
        if (config.onlysessiondirect && !session.isDirect) return '请在私聊中使用此指令'
        if (!logins.cancel(session)) return '当前没有正在进行的登录请求。'
        return session.text(prefix + 'loginCancelled')
    })
}
