import { Schema } from "koishi"

export interface Config {
    defaultTargetLang: string
    debugLogging?: boolean
}

export const Config: Schema<Config> = Schema.object({
    debugLogging: Schema.boolean().default(false).description('启用调试日志'),
    defaultTargetLang: Schema.string()
        .description("默认的目标语言代码（例如 'en', 'zh', 'ja' 等）")
        .default("en")
})
