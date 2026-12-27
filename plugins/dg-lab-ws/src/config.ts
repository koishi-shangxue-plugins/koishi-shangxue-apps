import { Schema } from "koishi";

export interface Config {
        debugLogging?: boolean
        port: string
}

export const Config: Schema<Config> = Schema.object({
        debugLogging: Schema.boolean().default(false).description('启用调试日志'),
        port: Schema.string().default("5555").description("Ws服务器监听端口")
}).description("Ws服务器配置")