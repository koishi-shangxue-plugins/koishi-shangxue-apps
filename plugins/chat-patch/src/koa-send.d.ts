// koa-send 没有内置声明，只描述静态资源路由用到的选项。
declare module 'koa-send' {
  import type { Context } from 'koa'
  import type Router from '@koa/router'

  function send(ctx: Context | Router.RouterContext, path: string, options: { root: string }): Promise<string | undefined>
  export = send
}
