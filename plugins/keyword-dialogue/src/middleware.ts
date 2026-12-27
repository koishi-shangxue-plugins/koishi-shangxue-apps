import { Context, Session, h } from 'koishi';
import path from 'node:path';
import type { Config, ReplyGroup, ReplyItem } from './index';
import { channelName, type KeywordStore } from './store';

export function registerMiddleware(ctx: Context, config: Config, root: string, store: KeywordStore,
  formatReply: (reply: ReplyItem, forward: boolean) => Promise<h | string>, logInfo: (data: unknown) => void) {
  const lastTriggerTimes: Record<string, number> = Object.create(null);
  if (config.Frequency_limitation > 0) ctx.setInterval(() => {
    const cutoff = Date.now() - config.Frequency_limitation * 1000;
    for (const key in lastTriggerTimes) if (lastTriggerTimes[key] <= cutoff) delete lastTriggerTimes[key];
  }, 60000);
  const sendReplies = async (session: Session, replyGroup: ReplyGroup) => {
    if (!replyGroup || replyGroup.length === 0) return;

    const replyway = replyGroup[0].replyway || config.MultisegmentAdditionRecoveryEffect;

    if (replyway === '1') {
      for (const reply of replyGroup) {
        logInfo(reply);
        const formattedReply = await formatReply(reply, false);
        if (!store.disposed) await session.send(formattedReply);
      }
    } else if (replyway === '2') {
      const formattedParts = await Promise.all(replyGroup.map(reply => formatReply(reply, false)));
      const combinedReply = h.normalize(formattedParts);
      logInfo(combinedReply);
      if (!store.disposed) await session.send(combinedReply);
    } else if (replyway === '3' || replyway === '4') {
      const isForward = replyway === '4';
      const result = h('figure');
      for (const reply of replyGroup) {
        const formattedReply = await formatReply(reply, isForward);
        if (typeof formattedReply === 'string') {
          result.children.push(h.text(formattedReply));
        } else {
          result.children.push(formattedReply);
        }
      }
      logInfo(result);
      if (!store.disposed) await session.send(result);
    }
  };

  const prefixes = config.prefix ?? ['', '/', '#'];
  function selectReply(keyword: string, text: string, count: number): number | undefined {
    if (keyword.startsWith('regex:')) {
      if (store.pattern(keyword.slice(6))?.test(text)) return Math.floor(Math.random() * count);
      return;
    }
    // 支持前缀和数字后缀，普通关键词无需正则编译。
    const key = config.Treat_all_as_lowercase ? keyword.toLowerCase() : keyword;
    for (const prefix of prefixes) {
      const base = prefix + key;
      if (!text.startsWith(base)) continue;
      if (text === base) return Math.floor(Math.random() * count);
      const suffix = text.slice(base.length).trimStart();
      if (/^\d+$/.test(suffix) && Number(suffix) > 0 && Number(suffix) <= count) return Number(suffix) - 1;
    }
  }

  const middlewareFunction = async (session: Session, next: () => Promise<void | h.Fragment>) => {
    const { channelId, platform } = session;
    let anothercontent = unescapeHtml(session.content).trim();
    // 移除开头的at内容
    if (platform === 'qq' || platform === 'qqguild') {
      anothercontent = unescapeHtml(session.stripped.content).trim();
    }
    // 将输入内容转换为小写
    if (config.Treat_all_as_lowercase) {
      anothercontent = anothercontent.toLowerCase();
    }
    // 统一at消息的格式
    if (config.Unified_at_field) {
      anothercontent = anothercontent.replace(/<at id="(\d+)" name="[^"]*"\s*\/>/g, '<at id="$1"/>');
    }

    logInfo(`用户输入内容为\n${anothercontent}`)

    const globalFilePath = path.join(root, 'global.json');
    const channelFilePath = path.join(root, `${channelName(channelId)}.json`);

    const checkAndSendRandomReply = async (filePath: string): Promise<boolean> => {
      const data = await store.read(filePath);
      if (store.disposed) return false;
      for (const keyword in data) {
        const replies = data[keyword];
        if (!Array.isArray(replies) || !replies.length) continue;
        const selected = selectReply(keyword, anothercontent, replies.length);
        if (selected === undefined) continue;

        const now = Date.now();
        const key = config.Type_of_restriction === '2' ? JSON.stringify([keyword, channelId]) : keyword;
        if (now - lastTriggerTimes[key] < config.Frequency_limitation * 1000) {
          logInfo("间隔时间未到，不触发回复");
          return true;
        }
        if (config.Frequency_limitation > 0) lastTriggerTimes[key] = now;
        await sendReplies(session, replies[selected]);
        return true;
      }
      return false;
    };

    if (await checkAndSendRandomReply(globalFilePath) || await checkAndSendRandomReply(channelFilePath)) {
      return;
    }
    return next();
  };

  const unescapeHtml = (str: string = '') => {
    return str.replace(/&amp;|&lt;|&gt;|&quot;|&#039;/g, (match) => {
      const unescapeMap: Record<string, string> = {
        '&amp;': '&',
        '&lt;': '<',
        '&gt;': '>',
        '&quot;': '"',
        '&#039;': "'"
      };
      return unescapeMap[match];
    });
  };

  if (config.Preposition_middleware) {
    ctx.middleware(middlewareFunction, true); // 使用前置中间件
  } else {
    ctx.middleware(middlewareFunction); // 使用普通中间件
  }
}
