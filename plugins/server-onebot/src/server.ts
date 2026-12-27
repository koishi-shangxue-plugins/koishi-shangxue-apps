import {
  ActionHandler,
  ActionMiddleware,
  OneBotActionDispatcher,
  OneBotActionRequest,
  OneBotActionResponse,
  OneBotRequestContext,
  RegisterActionOptions,
} from './types'
import { createHeartbeatEvent, createLifecycleEvent } from './utils'
import { sessionToOneBotEvent } from './overflow/messages'
import { MessageIdMapper } from './overflow/message-id-mapper'
import {
  DEFAULT_PASSIVE_REPLY_TTL_SECONDS,
  EntityCache,
  PassiveReplyCache,
} from './overflow/passive-reply-cache'
import { logInfo, loggerError } from './index'
import { WebSocketServer } from './network/websocket-server'
import { WebSocketClient } from './network/websocket-client'
import { Bot, Context, Service, Session, Universal } from 'koishi'
import { Config } from './index'
import { ActionRouter } from './action'
import { handleIdQuery } from './overflow/id-query'
import { registerIdentityTables } from './overflow/ids'
import { randomInt } from 'node:crypto'

export class OneBotService extends Service implements OneBotActionDispatcher {
  private wsServer?: WebSocketServer
  private wsClients: WebSocketClient[] = []
  private heartbeatTimer?: () => void
  private isStarted = false
  private isDisposed = false
  private router: ActionRouter
  private readonly state: {
    messageIdMapper: MessageIdMapper
    passiveReplyCache: PassiveReplyCache
    entityCache: EntityCache
  }

  constructor(ctx: Context, private serverConfig: Config) {
    super(ctx, 'onebot')
    registerIdentityTables(ctx)
    const ttl = serverConfig.passiveReplyTtl ?? DEFAULT_PASSIVE_REPLY_TTL_SECONDS
    this.state = {
      messageIdMapper: new MessageIdMapper({ initialId: randomInt(1, 0x80000000) }),
      passiveReplyCache: new PassiveReplyCache({ ttlMs: ttl * 1000 }),
      entityCache: new EntityCache(),
    }
    this.router = new ActionRouter(ctx, {
      selfId: serverConfig.selfId,
      selfname: serverConfig.selfname,
      groupname: serverConfig.groupname,
      appName: serverConfig.appName,
      overflowMode: !!serverConfig.overflowMode,
      autoPassiveReply: serverConfig.autoPassiveReply,
      textImageLayout: serverConfig.textImageLayout,
      ...this.state,
    })
  }

  async start() {
    if (this.isStarted || this.isDisposed) return
    this.isStarted = true
    logInfo('Starting OneBot server for %s', this.serverConfig.selfId)

    if (this.serverConfig.enabledWs) {
      this.wsServer = new WebSocketServer(this.ctx, this, {
        overflowMode: !!this.serverConfig.overflowMode,
        path: this.serverConfig.path || '/onebotserver',
        token: this.serverConfig.token,
        selfId: this.serverConfig.selfId,
        selfname: this.serverConfig.selfname,
        groupname: this.serverConfig.groupname,
        appName: this.serverConfig.appName,
      })
      logInfo('WebSocket server started at: %s', this.serverConfig.path || '/onebotserver')
    }

    if (this.serverConfig.enabledWsReverse) {
      const connections = this.serverConfig.connections?.filter(connection => connection.enabled && connection.url) || []
      for (const connection of connections) {
        const wsClient = new WebSocketClient(this.ctx, this, {
          url: connection.url,
          name: connection.name,
          token: connection.token,
          reconnectInterval: this.serverConfig.reconnectInterval || 3000,
          maxReconnectAttempts: this.serverConfig.maxReconnectAttempts || 5,
          selfId: this.serverConfig.selfId,
          selfname: this.serverConfig.selfname,
          groupname: this.serverConfig.groupname,
          appName: this.serverConfig.appName,
        })
        this.wsClients.push(wsClient)
        wsClient.start()
        logInfo(
          'Reverse WebSocket client connecting to: %s',
          connection.name ? `${connection.name} (${connection.url})` : connection.url,
        )
      }
      logInfo('Started %d reverse WebSocket clients', connections.length)
    }

    this.setupEventListeners()
    if (this.serverConfig.heartbeat?.enabled !== false) this.startHeartbeat()
    this.sendLifecycleEvent('connect')
    logInfo('OneBot server ready to accept connections')
  }

  async stop() {
    if (this.isDisposed) return

    try {
      this.sendLifecycleEvent('disable')
    } catch (error) {
      loggerError('Error sending lifecycle disable event:', error)
    }
    this.isDisposed = true

    if (this.heartbeatTimer) {
      this.heartbeatTimer()
      this.heartbeatTimer = undefined
    }
    if (this.wsServer) {
      this.wsServer.close()
      this.wsServer = undefined
    }
    for (const wsClient of this.wsClients) wsClient.stop()
    this.wsClients = []
    this.state.entityCache.clear()
    this.state.passiveReplyCache.clear()
    this.state.messageIdMapper.clear()
    this.isStarted = false
  }

  dispatch(request: OneBotActionRequest, context: OneBotRequestContext): Promise<OneBotActionResponse> {
    return this.router.dispatch(request, context)
  }

  invoke(action: string, params: Record<string, any> = {}, context: Partial<OneBotRequestContext> = {}) {
    return this.router.invoke(action, params, context)
  }

  registerAction(action: string, handler: ActionHandler, options?: RegisterActionOptions) {
    return this.router.registerAction(action, handler, options)
  }

  useAction(action: string | '*', middleware: ActionMiddleware) {
    return this.router.useAction(action, middleware)
  }

  register(action: string, handler: ActionHandler, options?: RegisterActionOptions) {
    return this.registerAction(action, handler, options)
  }

  use(action: string | '*', middleware: ActionMiddleware) {
    return this.useAction(action, middleware)
  }

  getActions() {
    return this.router.getActions()
  }

  private setupEventListeners() {
    this.ctx.middleware(async (session, next) => {
      if (this.isDisposed) return next()
      if (this.serverConfig.idQueries === true) {
        const reply = await handleIdQuery(session, this.ctx, this.state.entityCache)
        if (reply) return reply
      }
      void this.handleSessionEvent(session)
      return next()
    })

    const eventTypes = [
      'friend-request',
      'guild-member-request',
      'message-deleted',
      'guild-member-added',
      // Satori dispatches both aliases for a single removal.
      'guild-member-deleted',
    ]
    for (const eventType of eventTypes) {
      this.ctx.on(eventType as keyof import('koishi').Events, (session: Session) => {
        void this.handleSessionEvent(session)
      })
    }

    this.ctx.on('bot-status-updated', (bot) => this.handleBotStatusChange(bot))
  }

  private async convertSession(session: Session) {
    const entry = session.type === 'message' || session.type === 'message-created'
      ? this.state.passiveReplyCache.record(session) : undefined
    this.state.entityCache.recordSession(session)
    const event = await sessionToOneBotEvent(session, this.ctx, this.serverConfig.selfId, this.state)
    if (entry) entry.event = event
    return event
  }

  private async handleSessionEvent(session: Session) {
    if (this.isDisposed) return
    try {
      const event = await this.convertSession(session)
      if (!event) {
        logInfo('Session event could not be converted to OneBot event: %s', session.type)
        return
      }
      this.broadcastEvent(event)
    } catch (error) {
      loggerError('Failed to handle session event (%s): %s', session?.type, error instanceof Error ? error.message : String(error))
      if (error instanceof Error && error.stack) {
        logInfo('[onebot:session-error-stack] %s', error.stack)
      }
    }
  }

  private handleBotStatusChange(bot: Bot) {
    if (bot.status !== Universal.Status.ONLINE) return
    this.broadcastEvent(createLifecycleEvent(this.serverConfig.selfId, bot.platform, 'connect'))
  }

  private broadcastEvent(event: any) {
    if (this.isDisposed) return
    let totalSent = 0

    if (this.wsServer && this.serverConfig.enabledWs) {
      totalSent += this.wsServer.broadcast(event)
    }
    if (this.serverConfig.enabledWsReverse) {
      for (const wsClient of this.wsClients) {
        if (wsClient.isConnected() && wsClient.send(event)) totalSent++
      }
    }

    if (totalSent === 0 && (this.serverConfig.enabledWs || this.serverConfig.enabledWsReverse)) {
      logInfo('No OneBot WebSocket clients connected, event will not be sent')
    }
  }

  private startHeartbeat() {
    const interval = this.serverConfig.heartbeat?.interval || 5000
    this.heartbeatTimer = this.ctx.setInterval(() => {
      if (!this.isDisposed) {
        const online = this.ctx.bots.some(bot => bot.status === Universal.Status.ONLINE)
        this.broadcastEvent(createHeartbeatEvent(this.serverConfig.selfId, 'koishi', interval, online))
      }
    }, interval)
  }

  private sendLifecycleEvent(subType: 'enable' | 'disable' | 'connect') {
    this.broadcastEvent(createLifecycleEvent(this.serverConfig.selfId, 'koishi', subType))
  }

  getStatus() {
    const connectedClients = this.wsClients.filter(client => client.isConnected()).length
    return {
      actions: this.getActions(),
      wsServer: {
        enabled: !!this.wsServer,
        clientCount: this.wsServer?.getClientCount() || 0,
      },
      wsClients: {
        enabled: this.wsClients.length > 0,
        total: this.wsClients.length,
        connected: connectedClients,
        details: this.wsClients.map(client => client.getConnectionInfo()),
      },
      heartbeat: {
        enabled: !!this.heartbeatTimer,
        interval: this.serverConfig.heartbeat?.interval || 5000,
      },
    }
  }
}

export { OneBotService as OneBotServer }
