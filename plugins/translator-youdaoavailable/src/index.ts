import type { Context } from 'koishi';
import * as koishi from 'koishi';
import { createRequests } from './requests';
export const name = 'translation-youdao';
const logger = new koishi.Logger('translation-youdao');

export const Config = koishi.Schema.object({
  debugLogging: koishi.Schema.boolean().default(false).description('启用调试日志'),
});

function parseJson(response: { code?: number; data?: { translate_result?: unknown } }) {
  const text = response?.data?.translate_result;
  if (response?.code === 200 && typeof text === 'string') return text;
}

function parseText(pattern: RegExp) {
  return (response: unknown) => typeof response === 'string' ? response.match(pattern)?.[1] : undefined;
}

const zh_CN_default = {
  commands: {
    "translation-youdao": {
          description: "中英互译",
          messages: {
            "expect_text": "请输入要发送的文本。",
            "translating": "正在翻译，请稍候...",
            "translation_result": "翻译结果：",
            "translation_failed": "翻译失败，请稍后再试。"
          },
    "有道翻译": {
          description: "中英互译",
          messages: {
            "expect_text": "请输入要发送的文本。",
            "translating": "正在翻译，请稍候...",
            "translation_result": "翻译结果：",
            "translation_failed": "翻译失败，请稍后再试。"
          }
      }
    }
  }
};


export function apply(ctx: Context, config: ReturnType<typeof Config>) {
  const request = createRequests(ctx, message => {
    if (config.debugLogging) logger.info(message);
  });
  ctx.i18n.define("zh-CN", zh_CN_default);
  ctx.command('translation-youdao <content:text>')
      .alias('有道翻译')
      .action(async ({ session }, content) => {
          if (!content || content.trim() === '') {
              await session.send(session.text(".expect_text"));
              return;
          }
          await session.send(session.text(".translating"));
          const text = encodeURIComponent(content.replace(/\n/g, '\\n'));
          const result = await request(content, [
            { url: 'https://findmyip.net/api/translate.php?text=' + text, parse: parseJson },
            { url: 'https://api.suyanw.cn/api/fanyi2.php?msg=' + text, parse: parseText(/结果：(.*)/) },
            { url: 'http://hbkgds.com/api/fanyi.php?msg=' + text, parse: parseText(/翻译后：(.*)/) },
            { url: 'https://api.lolimi.cn/API/qqfy/api.php?msg=' + text, parse: parseText(/翻译内容：(.*)/) },
          ]);
          if (!ctx.scope.isActive) return;
          if (!result) return session.send(session.text('.translation_failed'));
          await session.send(session.text('.translation_result') + '\n\n' + result.replace(/\\{1,2}n/g, '\n'));
      });
}
