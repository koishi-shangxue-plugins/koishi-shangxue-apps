import Translator from './translator'
import { Config } from "./config"
import { Logger } from 'koishi'

export class UniversalTranslation extends Translator<Config> {

    declare logger: Logger

    async translate(options?: Translator.Result): Promise<string> {
        const q = encodeURIComponent(options.input)
        const to = encodeURIComponent(options.target || 'zh')
        const urls = [
            'https://suapi.net/api/text/translate?to=' + to + '&text[]=' + q,
            'https://findmyip.net/api/translate.php?text=' + q + '&target_lang=' + to,
        ]

        for (const url of urls) {
            try {
                const response = await this.ctx.http.get(url)
                const text = response.data?.[0]?.translations?.[0]?.text || response.data?.translate_result
                if (text) return text
            } catch (error) {
                this.logger.error('Translation request failed: %s', error.message)
            }
        }
    }
}
