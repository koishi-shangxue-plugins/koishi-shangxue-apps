/// <reference types="vite/client" />

declare module '*.vue' {
  import type { Component } from 'vue'
  const component: Component
  export default component
}

// Koishi WebUI 的组件会直接导入语言资源。
declare module '*.yml' {
  const messages: Record<string, unknown>
  export default messages
}

declare module '*.yaml' {
  const messages: Record<string, unknown>
  export default messages
}
