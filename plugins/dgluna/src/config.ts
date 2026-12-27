import { Schema } from "koishi"

export interface Config {
        debugLogging?: boolean
        endpoint: string
}

export const Config: Schema<Config> = Schema.object({
        debugLogging: Schema.boolean().default(false).description('启用调试日志'),
        endpoint: Schema.string().required().description("DG-Lab ws服务端地址`末尾无需斜杠`"),
})