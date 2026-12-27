import { WebSocket, WebSocketServer } from 'ws'
import { Context, Logger } from "koishi"
import { v4 as uuidv4 } from 'uuid'

type SendData = {
  type: string
  clientId: string
  targetId: string
  message: string
}

export class WsServer {
  public readonly clients = new Map<string, WebSocket>()
  public readonly relations = new Map<string, string>()
  public readonly clientTimers = new Map<string, () => void>()
  public readonly punishmentDuration = 5
  public readonly punishmentTime = 1
  public readonly heartbeatMsg = {
    type: "heartbeat",
    clientId: "",
    targetId: "",
    message: "200"
  }

  public logger: Logger
  public readonly wsServer: WebSocketServer
  private disposed = false

  constructor(private readonly ctx: Context, port: number, logger: Logger) {
    this.logger = logger

    this.wsServer = new WebSocketServer({ port: port })

    this.wsServer.on('error', error => logger.error(error))
    this.wsServer.on('connection', (socket) => {
      if (this.disposed) return socket.terminate()
      // 生成唯一的标识符
      const clientId = uuidv4()

      this.logger.info('新的 WebSocket 连接已建立，标识符为:', clientId)

      // 存储客户端
      this.clients.set(clientId, socket)

      // 发送标识符给客户端（格式固定，双方都必须获取才可以进行后续通信：比如浏览器和APP）
      socket.send(
        JSON.stringify({
          type: 'bind',
          clientId,
          message: 'targetId',
          targetId: ''
        })
      )

      this.MessageOn(socket)
      this.CloseOn(socket, clientId)
      this.ErrorOn(socket, clientId)
    })

    this.wsServer.on('listening', () => logger.info('WebSocket 正在监听:', port))

    ctx.on('dispose', () => {
      this.disposed = true
      this.logger.debug('ws server closing')
      for (const key of this.clientTimers.keys()) this.cancel(key)
      this.relations.clear()
      for (const socket of this.clients.values()) socket.terminate()
      this.clients.clear()
      return new Promise<void>(resolve => this.wsServer.close(() => resolve()))
    })
  }

  // 延迟覆盖与重复发送共用同一个通道键。
  private cancel(key: string) {
    this.clientTimers.get(key)?.()
    this.clientTimers.delete(key)
  }

  private cancelClient(clientId: string) {
    for (const [owner, target] of this.relations) {
      if (clientId !== owner && clientId !== target) continue
      for (const key of this.clientTimers.keys()) {
        if (key.startsWith(owner + '-')) this.cancel(key)
      }
    }
  }

  MessageOn(socket: WebSocket) {
    socket.on('message', (Message: string) => {
      if (this.disposed || socket.readyState !== WebSocket.OPEN) return
      this.logger.info("收到消息：" + Message)

      let data = null

      try {
        data = JSON.parse(Message)
        if (!data || typeof data !== 'object') throw new Error('消息格式无效')
      }
      catch (e) {
        // 非JSON数据处理
        socket.send(
          JSON.stringify({
            type: 'msg',
            clientId: "",
            targetId: "",
            message: '403'
          })
        )
        return
      }

      // 非法消息来源拒绝
      if (
        this.clients.get(data.clientId) !== socket &&
        this.clients.get(data.targetId) !== socket
      ) {
        socket.send(
          JSON.stringify({
            type: 'msg',
            clientId: "",
            targetId: "",
            message: '404'
          })
        )
        return
      }

      if (
        !data.type ||
        !data.clientId ||
        !data.message ||
        !data.targetId
      ) {
        return
      }

      // 优先处理绑定关系
      this.logger.info("收到消息" + JSON.stringify(data))
      this.logger.info("type: " + data.type)
      const { clientId, targetId, message, type } = data
      switch (data.type) {
        case "bind":
          // 服务器下发绑定关系
          if (
            this.clients.has(clientId) &&
            this.clients.has(targetId)
          ) {
            // relations的双方都不存在这俩id
            if (
              ![clientId, targetId]
                .some(
                  id => this.relations.has(id) ||
                    [...this.relations.values()].includes(id)
                )
            ) {
              this.relations.set(clientId, targetId)
              const client = this.clients.get(clientId)
              const sendData = {
                clientId,
                targetId,
                message: "200",
                type: "bind"
              }
              socket.send(JSON.stringify(sendData))
              client.send(JSON.stringify(sendData))
            }
            else {
              const data = {
                type: "bind",
                clientId,
                targetId,
                message: "400"
              }
              socket.send(JSON.stringify(data))
              return
            }
          } else {
            const sendData = {
              clientId,
              targetId,
              message: "401",
              type: "bind"
            }
            socket.send(JSON.stringify(sendData))
            return
          }
          break

        case 1:
        case 2:
        case 3:
          // 服务器下发APP强度调节
          if (this.relations.get(clientId) !== targetId) {
            const data = {
              type: "bind",
              clientId,
              targetId,
              message: "402"
            }
            socket.send(JSON.stringify(data))
            return
          }
          if (this.clients.has(targetId)) {
            const client = this.clients.get(targetId)
            const sendType = data.type - 1
            const sendChannel = data.channel ? data.channel : 1
            const sendStrength = data.strength ? data.strength : 1
            const msg = "strength-" + sendChannel + "+" + sendType + "+" + sendStrength
            const sendData = {
              type: "msg",
              clientId,
              targetId,
              message: msg
            }
            this.logger.info("发送消息：" + JSON.stringify(sendData))
            client.send(JSON.stringify(sendData))
          }
          break
        case 4:
          // 服务器下发指定APP强度
          if (this.relations.get(clientId) !== targetId) {
            const data = {
              type: "bind",
              clientId,
              targetId,
              message: "402"
            }
            socket.send(JSON.stringify(data))
            return
          }
          if (this.clients.has(targetId)) {
            const client = this.clients.get(targetId)
            const sendData = {
              type: "msg",
              clientId,
              targetId,
              message
            }
            client.send(JSON.stringify(sendData))
          }
          break
        case "clientMsg":
          // 服务端下发给客户端的消息
          if (this.relations.get(clientId) !== targetId) {
            const data = {
              type: "bind",
              clientId,
              targetId,
              message: "402"
            }
            socket.send(JSON.stringify(data))
            return
          }
          if (!data.channel) {
            // 240531.现在必须指定通道(允许一次只覆盖一个正在播放的波形)
            const data = {
              type: "error",
              clientId,
              targetId,
              message: "406-channel is empty"
            }
            socket.send(JSON.stringify(data))
            return
          }
          if (this.clients.has(targetId)) {
            //消息体 默认最少一个消息
            let sendtime = data.time ? data.time : this.punishmentDuration // AB通道的执行时间
            const target = this.clients.get(targetId) //发送目标
            const sendData = {
              type: "msg",
              clientId,
              targetId,
              message: "pulse-" + data.message
            }
            let totalSends = this.punishmentTime * sendtime
            const timeSpace = 1000 / this.punishmentTime

            if (this.clientTimers.has(clientId + "-" + data.channel)) {
              // A通道计时器尚未工作完毕, 清除计时器且发送清除APP队列消息，延迟150ms重新发送新数据
              // 新消息覆盖旧消息逻辑
              this.logger.info(
                "通道" +
                data.channel +
                "覆盖消息发送中，总消息数：" +
                totalSends + "持续时间A：" +
                sendtime
              )
              socket.send("当前通道" + data.channel + "有正在发送的消息，覆盖之前的消息")

              const key = clientId + "-" + data.channel
              this.cancel(key)

              // 发送APP波形队列清除指令
              switch (data.channel) {
                case "A":
                  const clearDataA = {
                    clientId,
                    targetId,
                    message: "clear-1",
                    type: "msg"
                  }
                  target.send(JSON.stringify(clearDataA))
                  break

                case "B":
                  const clearDataB = {
                    clientId,
                    targetId,
                    message: "clear-2",
                    type: "msg"
                  }
                  target.send(JSON.stringify(clearDataB))
                  break
                default:
                  break
              }

              const cancel = this.ctx.setTimeout(() => {
                // 防止旧的覆盖回调清除新任务。
                if (this.disposed || this.clientTimers.get(key) !== cancel) return
                this.clientTimers.delete(key)
                this.delaySendMsg(
                  clientId,
                  socket,
                  target,
                  sendData,
                  totalSends,
                  timeSpace,
                  data.channel
                )
              }, 150)
              this.clientTimers.set(key, cancel)
            }
            else {
              // 不存在未发完的消息 直接发送
              this.delaySendMsg(
                clientId,
                socket,
                target,
                sendData,
                totalSends,
                timeSpace,
                data.channel
              )
              this.logger.info(
                "通道" +
                data.channel +
                "消息发送中，总消息数：" +
                totalSends +
                "持续时间：" +
                sendtime
              )
            }
          } else {
            this.logger.info(`未找到匹配的客户端，clientId: ${clientId}`)
            const sendData = {
              clientId,
              targetId,
              message: "404",
              type: "msg"
            }
            socket.send(JSON.stringify(sendData))
          }
          break
        default:
          // 未定义的普通消息
          if (this.relations.get(clientId) !== targetId) {
            const data = {
              type: "bind",
              clientId,
              targetId,
              message: "402"
            }
            socket.send(JSON.stringify(data))
            return
          }
          if (this.clients.has(clientId)) {
            const client = this.clients.get(clientId)
            const sendData = {
              type,
              clientId,
              targetId,
              message
            }
            client.send(JSON.stringify(sendData))
          } else {
            // 未找到匹配的客户端
            const sendData = {
              clientId,
              targetId,
              message: "404",
              type: "msg"
            }
            socket.send(JSON.stringify(sendData))
          }
          break
      }
    })
  }

  private CloseOn(socket: WebSocket, clientId: string) {
    socket.on('close', () => {
      if (!this.clients.delete(clientId)) return
      this.logger.info('WebSocket 连接已关闭')
      this.cancelClient(clientId)
      this.relations.forEach((value, key) => {
        if (key === clientId) {
          //网页断开 通知app
          let appid = this.relations.get(key)
          let appClient = this.clients.get(appid)
          const data = {
            type: "break",
            clientId,
            targetId: appid,
            message: "209"
          }
          if (appClient?.readyState === WebSocket.OPEN) appClient.send(JSON.stringify(data))
          appClient?.close() // 关闭当前 WebSocket 连接
          this.relations.delete(key) // 清除关系
          this.logger.info("对方掉线，关闭" + appid)
        }
        else if (value === clientId) {
          // app断开 通知网页
          let webClient = this.clients.get(key)
          const data = {
            type: "break",
            clientId: key,
            targetId: clientId,
            message: "209"
          }
          if (webClient?.readyState === WebSocket.OPEN) webClient.send(JSON.stringify(data))
          webClient?.close() // 关闭当前 WebSocket 连接
          this.relations.delete(key) // 清除关系
          this.logger.info("对方掉线，关闭" + clientId)
        }
      })
      this.logger.info("已清除" + clientId + " ,当前size: " + this.clients.size)
    })
  }

  private ErrorOn(socket: WebSocket, clientId: string) {
    socket.on('error', (error) => {
      if (this.disposed || !this.clients.has(clientId)) return
      // 错误处理
      this.logger.error('WebSocket 异常:', error.message)
      this.cancelClient(clientId)
      socket.terminate()
      // 构造错误消息
      const errorMessage = 'WebSocket 异常: ' + error.message

      this.relations.forEach((value, key) => {
        // 遍历关系 Map，找到并通知没掉线的那一方
        if (key === clientId) {
          // 通知app
          let appid = this.relations.get(key)
          let appClient = this.clients.get(appid)
          const data = {
            type: "error",
            clientId: clientId,
            targetId: appid,
            message: "500"
          }
          if (appClient?.readyState === WebSocket.OPEN) appClient.send(JSON.stringify(data))
        }
        if (value === clientId) {
          // 通知网页
          let webClient = this.clients.get(key)
          const data = {
            type: "error",
            clientId: key,
            targetId: clientId,
            message: errorMessage
          }
          if (webClient?.readyState === WebSocket.OPEN) webClient.send(JSON.stringify(data))
        }
      })
    })
  }

  delaySendMsg(
    clientId: string,
    client: WebSocket,
    target: WebSocket,
    sendData: SendData,
    totalSends: number,
    timeSpace: number,
    channel: string
  ) {
    const key = clientId + '-' + channel
    if (this.disposed || !Number.isFinite(totalSends) || totalSends <= 0) return
    let cancel: (() => void) | undefined
    const send = () => {
      if (this.disposed || this.clientTimers.get(key) !== cancel) return
      if (client.readyState !== WebSocket.OPEN || target.readyState !== WebSocket.OPEN) {
        this.cancel(key)
        return
      }
      target.send(JSON.stringify(sendData))
      if (--totalSends <= 0) {
        this.cancel(key)
        client.send("发送完毕")
      }
    }
    this.cancel(key)
    if (totalSends > 1) {
      cancel = this.ctx.setInterval(send, timeSpace)
      this.clientTimers.set(key, cancel)
    }
    send()
  }
}
