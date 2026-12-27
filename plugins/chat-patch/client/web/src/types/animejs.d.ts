// 仅声明当前使用的 animejs 时间线接口。
declare module 'animejs' {
    interface Timeline {
        add(options: {
            targets?: object
            duration: number
            easing?: string
            loop?: number
            translateX?: number | number[]
            rotate?: { value: number; duration: number; easing: string }[]
        }): Timeline
        change?: () => void
        changeComplete?: () => void
    }

    const anime: { timeline(options: { targets: HTMLElement | null }): Timeline }
    export default anime
}
