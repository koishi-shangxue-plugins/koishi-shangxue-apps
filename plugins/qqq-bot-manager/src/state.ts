import type { Context, Session } from 'koishi'

export interface Account {
    uin: string
    quid: string
    ticket: string
    appid: string
}

export interface Login {
    controller: AbortController
    account?: Account
}

function key(session: Session) {
    return JSON.stringify([session.platform, session.selfId, session.userId])
}

// 每个插件实例独立保存状态，取消后旧任务不能覆盖新登录。
export class Logins {
    private entries = new Map<string, Login>()
    private disposed = false

    constructor(private ctx: Context) {
        ctx.on('dispose', () => {
            this.disposed = true
            for (const entry of this.entries.values()) entry.controller.abort()
            this.entries.clear()
        })
    }

    get(session: Session) {
        return this.entries.get(key(session))
    }

    start(session: Session): Login | undefined {
        if (this.disposed || this.get(session)) return
        const entry = { controller: new AbortController() }
        this.entries.set(key(session), entry)
        return entry
    }

    cancel(session: Session, entry = this.get(session)) {
        if (!entry || entry !== this.get(session)) return false
        this.entries.delete(key(session))
        entry.controller.abort()
        return true
    }

    wait(entry: Login, ms: number) {
        const { signal } = entry.controller
        if (signal.aborted) return Promise.resolve()
        return new Promise<void>(resolve => {
            const finish = () => {
                signal.removeEventListener('abort', finish)
                clear()
                resolve()
            }
            const clear = this.ctx.setTimeout(finish, ms)
            signal.addEventListener('abort', finish, { once: true })
        })
    }
}
