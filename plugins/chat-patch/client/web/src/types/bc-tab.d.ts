import type { App, DefineComponent } from 'vue'

// bc-tab 发布的是 Vue 源码，按组件公开的属性、事件和方法声明类型。
declare const BcTab: DefineComponent<
    { title?: string; onSelected?: (index: number) => void },
    { tabSelect(index: number): void },
    { tabId: string; selectIndex: number }
> & { install(app: App): void }

export default BcTab
