/// <reference types="vite/client" />

// 普通 tsc 不解析 Vue 脚本，补充消息模块使用的两个具名导出。
declare module '*/FileManager.vue' {
  export function addDownloadTask(info: {
    fileName: string
    fileSize: number
    filePath: string
    url: string
    onProgress?: (progress: number) => void
    onComplete?: () => void
    onError?: (error: string) => void
  }): string
  export function completeUploadTask(taskId: string): void
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<object, object, unknown>
  export default component
}

declare module '*.yaml' {
  const content: unknown
  export default content
}

declare module '*.yml' {
  const content: unknown
  export default content
}

declare module '*.po' {
  const value: string
  export default value
}

declare interface Window {
  moYu?: unknown
  pinyin?: {
    pinyin: (value: string, options: {
      heteronym: boolean
      compact: boolean
      style: string
    }) => string[][]
  }
  _AMapSecurityConfig?: string
  electron?: {
    shell?: {
      openPath?: (...args: unknown[]) => Promise<unknown>
      openExternal?: (url: string) => Promise<unknown>
    }
    process?: {
      platform?: string
      versions?: Record<string, string>
    }
    ipcRenderer?: {
      invoke?: (...args: unknown[]) => Promise<unknown>
      on?: (...args: unknown[]) => void
    }
    webUtils?: {
      getPathForFile?: (file: File) => string
    }
  }
  __TAURI_INTERNALS__?: unknown
  Capacitor?: {
    isNativePlatform?: () => boolean
    getPlatform?: () => string
  }
}
