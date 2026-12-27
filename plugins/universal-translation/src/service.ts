import Translator from './translator'
import { Config } from './config'
import { Context, Logger } from 'koishi'
import { createRequests } from './requests'

interface TranslationResponse {
  data?: { translate_result?: unknown } | { translations?: { text?: unknown }[] }[]
}

function parse(value: TranslationResponse): string | undefined {
  const data = value?.data
  const text = Array.isArray(data) ? data[0]?.translations?.[0]?.text : data?.translate_result
  if (typeof text === 'string') return text
}

export class UniversalTranslation extends Translator<Config> {
  declare logger: Logger
  private readonly request: ReturnType<typeof createRequests>

  constructor(ctx: Context, config: Config) {
    super(ctx, config)
    this.request = createRequests(ctx, message => {
      if (config.debugLogging) this.logger.info(message)
    })
  }

  async translate(options?: Translator.Result): Promise<string> {
    if (!options?.input?.trim()) return ''
    const target = options.target || 'zh'
    const q = encodeURIComponent(options.input)
    const to = encodeURIComponent(target)
    return this.request(JSON.stringify([target, options.input]), [
      { url: `https://suapi.net/api/text/translate?to=${to}&text[]=${q}`, parse },
      { url: `https://findmyip.net/api/translate.php?text=${q}&target_lang=${to}`, parse },
    ])
  }
}
