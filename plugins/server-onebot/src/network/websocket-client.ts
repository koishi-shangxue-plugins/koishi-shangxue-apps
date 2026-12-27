import {
  ClientState,
  OneBotActionDispatcher,
  OneBotActionRequest,
  OneBotActionResponse,
  OneBotRequestContext,
} from '../types'
import { logInfo, loggerError, loggerInfo } from '../index'
import { Context } from 'koishi'
import { WebSocket } from 'ws'

type ClientConfig = {
  url: string
  name?: string
  token?: string
  reconnectInterval: number
  maxReconnectAttempts?: number
  selfId: string
  selfname?: string
  groupname?: string
  appName?: string
}

type CachedResponse = {
  timestamp: number
  response: OneBotActionResponse
}

export class WebSocketClient {
  private socket: WebSocket | null = null
  private reconnectTimer: (() => void) | null = null
  private cleanupTimer?: () => void
  private isConnecting = false
  private isStopped = false
  private reconnectAttempts = 0
  private recentRequests = new Map<string, CachedResponse>()

  constructor(
    private ctx: Context,
    private dispatcher: OneBotActionDispatcher,
    private config: ClientConfig,
  ) {}

  start() {
    this.cleanupTimer ??= this.ctx.setInterval(() => this.cleanupRecentRequests(), 10000)
    this.isStopped = false
    this.reconnectAttempts = 0
    void this.connect()
  }

  stop() {
    logInfo('Stopping WebSocket client for: %s', this.getDisplayName())
    this.isStopped = true

    if (this.reconnectTimer) {
      this.reconnectTimer()
      this.reconnectTimer = null
    }
    if (this.cleanupTimer) {
      this.cleanupTimer()
      this.cleanupTimer = undefined
    }
    this.recentRequests.clear()
    if (this.socket) {
      this.socket.removeAllListeners()
      // 握手中断也会异步触发 error，避免卸载后产生未处理异常。
      this.socket.on('error', () => {})
      this.socket.terminate()
      this.socket = null
    }
    this.isConnecting = false
  }

  private async connect() {
    if (this.isStopped || this.isConnecting || this.socket) return

    this.isConnecting = true
    logInfo('Connecting to reverse WebSocket: %s', this.getDisplayName())

    try {
      const headers: Record<string, string> = {
        'x-client-role': 'Universal',
        'x-self-id': this.config.selfId,
        'user-agent': 'Koishi-OneBot-Server',
      }
      if (this.config.token?.trim()) {
        headers.Authorization = `Bearer ${this.config.token}`
      }

      this.socket = new WebSocket(this.config.url, { headers })
      this.socket.on('open', () => {
        this.isConnecting = false
        this.reconnectAttempts = 0
        loggerInfo('Reverse WebSocket connected successfully to: %s', this.getDisplayName())
        this.sendLifecycleEvent('connect')
      })
      this.socket.on('message', async (data) => {
        try {
          await this.handleMessage(data.toString())
        } catch (error) {
          loggerError('Unhandled reverse WebSocket message error: %s', this.getErrorMessage(error))
        }
      })
      this.socket.on('close', (code, reason) => {
        this.isConnecting = false
        this.socket = null
        this.recentRequests.clear()
        loggerInfo(
          'Reverse WebSocket disconnected from: %s (code: %d, reason: %s)',
          this.getDisplayName(), code, reason?.toString() || 'none',
        )
        this.scheduleReconnect()
      })
      this.socket.on('error', (error) => {
        this.isConnecting = false
        loggerError('Reverse WebSocket connection error for %s: %o', this.getDisplayName(), error)
      })
    } catch (error) {
      this.isConnecting = false
      loggerError('Failed to connect reverse WebSocket to %s: %s', this.getDisplayName(), this.getErrorMessage(error))
      this.scheduleReconnect()
    }
  }

  private scheduleReconnect() {
    if (this.isStopped || this.reconnectTimer) return

    const maxAttempts = this.config.maxReconnectAttempts || 5
    if (this.reconnectAttempts >= maxAttempts) {
      loggerError('Max reconnection attempts (%d) reached for %s, giving up', maxAttempts, this.getDisplayName())
      return
    }

    this.reconnectAttempts++
    this.reconnectTimer = this.ctx.setTimeout(() => {
      this.reconnectTimer = null
      void this.connect()
    }, this.config.reconnectInterval)
    logInfo(
      'Will reconnect to %s in %d ms (attempt %d/%d)',
      this.getDisplayName(), this.config.reconnectInterval, this.reconnectAttempts, maxAttempts,
    )
  }

  private async handleMessage(data: string) {
    const socket = this.socket
    if (this.isStopped || !socket) return
    let request: OneBotActionRequest
    try {
      request = JSON.parse(data)
    } catch {
      logInfo('Invalid JSON message received from %s: %s', this.getDisplayName(), data)
      return
    }

    if (request && typeof request === 'object' && !request.action && 'post_type' in request && request.post_type) {
      logInfo('Received OneBot event from %s', this.getDisplayName())
      return
    }

    if (!request?.action) {
      return this.send({
        status: 'failed',
        retcode: 1400,
        message: 'Missing action field',
        echo: request?.echo,
      })
    }

    const client: ClientState = {
      authorized: true,
      selfId: this.config.selfId,
    }
    if (request?.action?.includes('send_') && request.params?.message_id) {
      client.lastMessageId = String(request.params.message_id)
    }

    loggerInfo('[onebot:reverse-request] Action: %s, Echo: %s', request.action, request.echo || 'none')

    const requestKey = this.getRequestKey(request)
    const cacheable = request?.echo != null && request.action?.startsWith('send_')
    const cached = cacheable && this.recentRequests.get(requestKey)
    if (cached && Date.now() - cached.timestamp < 5000) {
      logInfo('[onebot:reverse-response-cache] Action: %s, Echo: %s', request.action, request.echo || 'none')
      this.send(cached.response)
      return
    }

    const context: OneBotRequestContext = {
      request,
      client,
      endpoint: {
        id: `reverse:${this.config.name ?? this.config.url}`,
        direction: 'reverse',
        transport: 'websocket',
        selfId: this.config.selfId,
        appName: this.config.appName,
      },
    }
    const startedAt = Date.now()
    const response = await this.dispatch(request, context)
    if (this.isStopped || this.socket !== socket) return
    if (cacheable && response.status === 'ok') this.recentRequests.set(requestKey, { timestamp: Date.now(), response })
    const sent = this.send(response)
    logInfo(
      '[onebot:reverse-response] Action: %s, Status: %s, Retcode: %d, Duration: %dms, Echo: %s, Sent: %s',
      request.action, response.status, response.retcode, Date.now() - startedAt, request.echo || 'none', sent,
    )
  }

  private async dispatch(
    request: OneBotActionRequest,
    context: OneBotRequestContext,
  ): Promise<OneBotActionResponse> {
    try {
      return await this.dispatcher.dispatch(request, context)
    } catch (error) {
      const message = this.getErrorMessage(error)
      loggerError('[onebot:reverse-dispatch-error] %s', message)
      return {
        status: 'failed',
        retcode: 1400,
        message,
        echo: request?.echo,
      }
    }
  }

  send(event: any) {
    const socket = this.socket
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      loggerError(
        'Cannot send OneBot message to %s: socket is not open (state: %s)',
        this.getDisplayName(), socket?.readyState ?? 'none',
      )
      return false
    }
    try {
      const payload = JSON.stringify(event)
      socket.send(payload)
      return true
    } catch (error) {
      loggerError('Failed to send OneBot message to reverse WebSocket: %s', this.getErrorMessage(error))
      return false
    }
  }

  isConnected() {
    return this.socket?.readyState === WebSocket.OPEN
  }

  getConnectionInfo() {
    const maxAttempts = this.config.maxReconnectAttempts || 5
    return {
      url: this.config.url,
      name: this.config.name,
      connected: this.isConnected(),
      reconnectAttempts: this.reconnectAttempts,
      maxReconnectAttempts: maxAttempts,
      canReconnect: this.reconnectAttempts < maxAttempts && !this.isStopped,
      isStopped: this.isStopped,
    }
  }

  resetReconnectState() {
    this.reconnectAttempts = 0
    if (this.isStopped) return
    if (this.reconnectTimer) {
      this.reconnectTimer()
      this.reconnectTimer = null
    }
    void this.connect()
  }

  private sendLifecycleEvent(subType: 'connect' | 'enable' | 'disable') {
    this.send({
      time: Math.floor(Date.now() / 1000),
      self_id: Number(this.config.selfId) || this.config.selfId,
      post_type: 'meta_event',
      meta_event_type: 'lifecycle',
      sub_type: subType,
    })
  }

  private getRequestKey(request: OneBotActionRequest) {
    return `${this.config.url}:${request?.action ?? ''}:${JSON.stringify(request?.params ?? {})}:${request?.echo ?? 'no-echo'}`
  }

  private cleanupRecentRequests() {
    const now = Date.now()
    for (const [key, cached] of this.recentRequests) {
      if (now - cached.timestamp > 5000) this.recentRequests.delete(key)
    }
  }

  private getDisplayName() {
    return this.config.name ? `${this.config.name} (${this.config.url})` : this.config.url
  }

  private getErrorMessage(error: any) {
    return error instanceof Error ? error.message : String(error)
  }
}
