import type { Context } from 'koishi'
import type { Config } from './index'
import { checkFilterConditions } from './filters'
import type { DialogueStore } from './store'
import { executeTemplate, type TemplateLogger } from './utils'

export function registerMiddleware(ctx: Context, config: Config, store: DialogueStore, logs: TemplateLogger) {
  ctx.middleware(async (session, next) => {
    const content = config.useStrippedContent ? session.stripped.content : session.content
    if (!content || store.stopped) return next()

    for (const { dialogue, pattern } of store.rules) {
      // 先匹配问题，只有命中的规则才查询用户字段。
      if (pattern ? !pattern.test(content) : content !== dialogue.question) continue
      if (!await checkFilterConditions(dialogue, session)) continue
      if (store.stopped) return
      const result = await executeTemplate(dialogue.answer, ctx, config, session, logs)
      if (!store.stopped) await session.send(result)
      return
    }

    return next()
  }, config.prepositionMiddleware)
}
