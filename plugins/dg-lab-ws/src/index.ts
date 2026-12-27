import { Context } from 'koishi'
import { WsServer } from './wsServer'
import { Config } from './config'

export const name = 'dg-lab-ws'
export * from './config'
export const usage = `
<div style="text-align: center;">
<img src="https://dungeon-lab.cn/img/icons/u95.png" width="200" height="66" alt="DG-LAB Logo">
</div>

<p>通过安装和配置本插件，你可以实现公网命令转发和连接管理，让多个用户共享一个 WebSocket 服务器实例。</p>

<ul>
<li><code>port</code>：WebSocket 服务器的端口。</li>
</ul>

<p><strong>注意：</strong>本插件提供的服务是一个 WebSocket 服务。与 DG-LAB 的 WebSocket 服务器连接时，强制需要二维码链接。二维码对应内容必定包含本插件服务器的地址，因此本插件一会泄露服务器 IP。请谨慎考虑后再决定是否开启公开服务。</p>

`;
export function apply(ctx: Context, config: Config) {
  const port = Number(config.port)
  const logger = ctx.logger(name)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    logger.warn('监听端口无效')
    return
  }
  new WsServer(ctx, port, logger, (message, ...args) => {
    if (config.debugLogging) logger.info(message, ...args)
  })
}
