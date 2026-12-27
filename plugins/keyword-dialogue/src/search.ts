import { h, type Context, type Session } from 'koishi';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { Config, ReplyItem } from './index';
import { channelName, type KeywordStore } from './store';

export function registerSearch(ctx: Context, config: Config, root: string, store: KeywordStore,
  hasPermission: (session: Session, command: '查看关键词列表' | '查找关键词') => boolean,
  formatReply: (reply: ReplyItem, forward: boolean) => Promise<h | string>) {
  const { ViewKeywordList, KeywordOfSearch } = config.command;
  async function searchFiles(session: Session) {
    const current = channelName(session.channelId) + '.json';
    if (config.Search_Range === '2') return (await readdir(root)).filter(file => file.endsWith('.json'));
    return config.Search_Range === '3' ? [current, 'global.json'] : [current];
  }

  function calculateFontSize(numKeywords: number, maxFontSize: number, minFontSize: number): number {
    const m = (minFontSize - maxFontSize) / (40 - 1);
    const b = maxFontSize - m;
    return m * numKeywords + b;
  }

  // 查看关键词列表指令
  ctx.command(`keyword-dialogue/${ViewKeywordList}`)
    .action(async ({ session }) => {
      if (!session) return;
      if (!hasPermission(session, '查看关键词列表')) {
        await session.send(session.text(".channel_admin_auth"));
        return;
      }

      const keys = new Set<string>();
      for (const file of await searchFiles(session)) {
        const data = await store.read(path.join(root, file));
        for (const key of Object.keys(data)) keys.add(key);
      }
      const keywords = [...keys];
      if (keywords.length === 0) {
        await session.send('当前没有关键词。');
        return;
      }

      if (config.Type_of_ViewKeywordList === '1') {
        // 返回文字列表
        const message = keywords.join('\n');
        await session.send(h.text(message));
      } else if (config.Type_of_ViewKeywordList === '2') {
        const puppeteer = ctx.get('puppeteer')
        if (!puppeteer) {
          await session.send("puppeteer 服务未启用。");
          return;
        }
        const template = await readFile(path.resolve(__dirname, '../src/keywords.html'), 'utf8');
        for (let i = 0; i < keywords.length && !store.disposed; i += 40) {
          const pageKeywords = keywords.slice(i, i + 40);
          const page = await puppeteer.page();
          try {
            const size = calculateFontSize(pageKeywords.length, 120, 40);
            await page.setViewport({ width: 1080, height: 1920 });
            await page.setContent(template);
            // 将关键词按纯文本写入，保留特殊字符。
            await page.evaluate((words: string[], fontSize: number) => {
              const item = document.querySelector<HTMLTemplateElement>('#item')!;
              for (const word of words) {
                const node = item.content.firstElementChild!.cloneNode(true) as HTMLElement;
                node.style.fontSize = fontSize + 'px';
                node.textContent = word;
                item.before(node);
              }
            }, pageKeywords, size);
            const buffer = await page.screenshot({ type: 'png' });
            if (!store.disposed) await session.send(h.image(buffer, 'image/png'));
          } finally {
            await page.close();
          }
        }
      }
    });

  // 搜索关键词
  ctx.command(`keyword-dialogue/${KeywordOfSearch} [Keyword]`)
    .action(async ({ session }, Keyword: string) => {
      if (!session) return;
      if (!hasPermission(session, '查找关键词')) {
        await session.send(session.text(".channel_admin_auth"));
        return;
      }
      if (!Keyword) {
        await session.send(h.text(session.text(`.no_Valid_Keyword`)));
        return;
      }

      const { Find_Return_Preset: preset, Return_Limit: limit } = config;
      const query = config.Treat_all_as_lowercase ? Keyword.toLowerCase() : Keyword;
      const results: string[] = [];
      for (const file of await searchFiles(session)) {
        const data = await store.read(path.join(root, file));
        for (const key in data) {
          const normalizedKey = config.Treat_all_as_lowercase ? key.toLowerCase() : key;
          if (!normalizedKey.includes(query)) continue;
          const channel = file.slice(0, -5);
          if (preset === '2') {
            results.push(h.unescape(session.text('.Keyword_found_in_channel', [channel, key])));
          } else {
            const replies = await Promise.all(data[key].map(async group => {
              const parts = await Promise.all(group.map(reply => formatReply(reply, false)));
              return h.normalize(parts).join('');
            }));
            const content = replies.join('\n\n');
            results.push(h.unescape(preset === '1'
              ? session.text('.Keyword_found_content_only', [key, content])
              : session.text('.Keyword_found', [channel, key, content])));
          }
          if (limit === '2') break;
        }
        if (limit === '2' && results.length) break;
      }
      if (store.disposed) return;
      if (results.length === 0) {
        await session.send(session.text(`.Keyword_not_found`, [Keyword]));
      } else {
        await session.send(h.normalize(results).join('\n\n'));
      }
    });
}
