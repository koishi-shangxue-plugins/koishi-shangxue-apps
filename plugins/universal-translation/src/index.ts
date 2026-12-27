import { Context } from 'koishi'
import { Config } from './config'
import { UniversalTranslation } from './service'
export const languageMap: Record<string, string> = require('./languageMap.json')

export * from './config'

export const name = 'universal-translation'

export const usage = `
当您在使用我们的插件时，如果想要指定翻译为目标语言，请按照以下格式进行交互：
\`翻译一下 -t ja 这里是需要被翻译为日语的中文\`

请注意，必须将目标语言参数放在被翻译文本之前，而不是：
\`翻译一下 这里是需要被翻译为日语的中文 -t ja\`

这样可以确保插件正确解析并执行翻译请求。
`

export function apply(ctx: Context, config: Config) {
    const translation = new UniversalTranslation(ctx, config)

    ctx.command("universal-translation <text:text>", "翻译一下")
        .alias("翻译一下")
        .option('to', '-t [language] 指定翻译的目标语言', { fallback: config.defaultTargetLang})
        .action(async ({ options }, text) => {
            if (!text) {
                return '请输入要翻译的文本...'
            }

            const to = options.to
                ? (languageMap[options.to] || options.to)
                : config.defaultTargetLang

            const result = await translation.translate({
                input: text,
                target: to
            })
            if (ctx.scope.isActive) return result || '翻译失败，请稍后再试。'
        })

    ctx.command('universal-translation/语言代码对照表')
        .action(async () => {
            return '注意：并不是所列语言均支持翻译，此表仅供参考语言代码\n对照表请见这里【http://www.lingoes.cn/zh/translator/langcode.htm】'
        })
}
