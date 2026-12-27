import { AsyncLocalStorage } from 'node:async_hooks'
import { Service, type Context, type Session, type Universal } from 'koishi'

interface Turn {
  resolve: (text: string) => void
  cancel: () => void
  flush?: () => void
  messages: string[]
  sending: number
  allowed: string[]
}

interface Dialogue {
  channel: string
  lastInput: string
  lastReply?: string
  turn?: Turn
  prompt?: (input?: Session) => void
}

// 一次对话可以跨越多次 HTTP 请求，每一轮只结算自己的回复。
export class Dialogues {
  private current = new AsyncLocalStorage<Dialogue>()
  private sessions = new WeakMap<object, Dialogue>()
  private active = new Set<Dialogue>()
  private stopped = false

  private scopedSessions = new WeakMap<object, Session>()

  constructor(private ctx: Context) {
    // execute 会重新混入 Session 方法，仅为当前适配器创建的事件恢复包装。
    ctx.on('command/before-execute', argv => {
      const scoped = this.scopedSessions.get(argv.session?.event)
      if (scoped) argv.session = scoped
    }, true)
  }

  start() {
    this.stopped = false
  }

  stop() {
    this.stopped = true
    for (const dialogue of this.active) this.close(dialogue)
    this.current.disable()
  }

  private close(dialogue: Dialogue) {
    this.active.delete(dialogue)
    dialogue.prompt?.()
    this.finish(dialogue)
  }

  private finish(dialogue: Dialogue) {
    const turn = dialogue.turn
    if (!turn) return
    dialogue.turn = undefined
    turn.cancel()
    turn.flush?.()
    dialogue.lastReply = turn.messages.join('\n') || ' '
    turn.resolve(dialogue.lastReply)
    if (!dialogue.prompt) this.active.delete(dialogue)
  }

  private wait(dialogue: Dialogue, timeout: number): Promise<Session | undefined> {
    if (!dialogue.turn || dialogue.prompt || this.stopped) return Promise.resolve(undefined)
    return new Promise(resolve => {
      const complete = (input?: Session) => {
        if (dialogue.prompt !== complete) return
        cancel()
        dialogue.prompt = undefined
        if (!input && !dialogue.turn) this.active.delete(dialogue)
        resolve(input)
      }
      const cancel = this.ctx.setTimeout(() => complete(), timeout)
      dialogue.prompt = complete
      // 先返回提问，让客户端能够发出下一轮请求。
      if (!dialogue.turn.sending) this.finish(dialogue)
    })
  }

  request(session: Session, input: string, previous: string | undefined, reply: string | undefined,
    allowed: string[], dispatch: (session: Session) => void) {
    if (this.stopped) return Promise.resolve('')
    const channel = session.channelId
    // 多个等待中的提问需要聊天历史来消歧，不能覆盖另一个请求。
    const matches = [...this.active].filter(d => d.channel === channel && d.prompt && !d.turn
      && (previous === undefined || d.lastInput === previous)
      && (reply === undefined || d.lastReply?.trim() === reply.trim()))
    const dialogue: Dialogue = matches.length === 1 ? matches[0] : { channel, lastInput: input }
    this.active.add(dialogue)
    dialogue.lastInput = input
    this.sessions.set(session.event, dialogue)
    const prompt = ((first?: number | ((input: Session) => unknown), options?: { timeout?: number }) => {
      const timeout = typeof first === 'number' ? first : options?.timeout ?? 60000
      return this.wait(dialogue, timeout).then(async next => {
        if (!next) return
        if (typeof first !== 'function') return next.content
        const result = await first(next)
        if (result == null && dialogue.turn) this.current.run(dialogue, () => dispatch(next))
        return result
      })
    }) as Session['prompt']
    // Koishi 通过上下文混入 prompt，直接给 session 赋值会被混入方法覆盖。
    const scoped = new Proxy(this.ctx.reflect.trace(session), {
      get(target, key, receiver) {
        if (key === 'prompt') return prompt
        if (key === Service.tracker) return undefined
        return Reflect.get(target, key, receiver)
      },
    })
    this.scopedSessions.set(session.event, scoped)
    return new Promise<string>((resolve, reject) => {
      const cancel = this.ctx.setTimeout(() => this.close(dialogue), 30000)
      dialogue.turn = { resolve, cancel, messages: [], sending: 0, allowed }
      try {
        if (dialogue.prompt) dialogue.prompt(scoped)
        else this.current.run(dialogue, () => dispatch(scoped))
      } catch (error) {
        reject(error)
        this.close(dialogue)
      }
    })
  }

  async send(channel: string, options: Universal.SendOptions | undefined, render: (allowed: string[]) => Promise<string>) {
    const dialogue = (options?.session && this.sessions.get(options.session.event)) ?? this.current.getStore()
    if (!dialogue?.turn || dialogue.channel !== channel) return false
    const turn = dialogue.turn
    turn.flush?.()
    turn.flush = undefined
    turn.sending++
    const index = turn.messages.push('') - 1
    try {
      turn.messages[index] = await render(turn.allowed)
      return dialogue.turn === turn
    } finally {
      turn.sending--
      if (!turn.sending && dialogue.turn === turn) {
        if (dialogue.prompt) this.finish(dialogue)
        else turn.flush = this.ctx.setTimeout(() => this.finish(dialogue), 50)
      }
    }
  }
}
