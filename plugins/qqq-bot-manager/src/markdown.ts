import type { Session } from 'koishi'
import type { Config, Logs } from './index'

interface Adapter {
    sendMessage(id: string, data: object): Promise<unknown>
    sendPrivateMessage(id: string, data: object): Promise<unknown>
}

function button(label: string, data: string, type = 2) {
    return {
        render_data: { label, style: type === 0 ? 1 : 2 },
        action: { type, permission: { type: 2 }, data, enter: true },
    }
}

export function createMarkdown(config: Config, logs: Logs) {
    const command = (label: string) => button(label, config.commandName + ' ' + label)
    const actions = [command(config.botdatacommandName), command(config.messagecommandName)]
    const cancel = [command(config.cancellogincommandName)]

    async function send(session: Session & { qq?: Adapter, qqguild?: Adapter }, content: string, rows: ReturnType<typeof button>[][]) {
        const message = {
            msg_type: 2,
            msg_id: session.messageId,
            markdown: { content },
            keyboard: { content: { rows: rows.map(buttons => ({ buttons })) } },
        }
        const adapter = session.qq ?? session.qqguild
        try {
            if (session.event.guild?.id && adapter) await adapter.sendMessage(session.channelId, message)
            else if (session.event.user?.id && session.qq) await session.qq.sendPrivateMessage(session.event.user.id, message)
            else await session.send(content)
        } catch {
            logs.error('发送 markdown 消息失败')
            throw new Error('发送 markdown 消息失败')
        }
    }

    return {
        menu: (session: Session) => send(session, '请使用手机QQ 点击 登录按钮：', [[command(config.logincommandName)], actions]),
        progress: (session: Session, message: string) => send(session, message, [cancel]),
        login: (session: Session, url: string) => send(session, '请使用手机QQ 点击 登录按钮：\n---\n登录完成后，请点击下方功能按钮以查询数据。', [[button('点击登录', url, 0)], cancel, actions]),
        result: (session: Session, text: string) => send(session, '```\n' + text + '\n```', [actions]),
    }
}

export type Markdown = ReturnType<typeof createMarkdown>
