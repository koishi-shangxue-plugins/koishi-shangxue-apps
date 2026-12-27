import type { Context, Session } from 'koishi';
import path from 'node:path';
import type { PluginConfig } from './index';
import { downloadImage, extractUrls, filenameFor } from './images';
import { ImageRecords, saveImage } from './records';

interface Logs {
  debug(message: string): void;
  warn(message: string): void;
  error(message: string, error: unknown): void;
}

// 与 session.prompt 相同地按会话接收下一条消息，卸载时主动结束等待。
function prompt(ctx: Context, session: Session): Promise<string | undefined> {
  if (!ctx.scope.isActive) return Promise.resolve(undefined);
  return new Promise(resolve => {
    function finish(content?: string) {
      stopListening();
      stopTimer();
      unregister();
      resolve(content);
    }
    const stopListening = session.middleware(reply => {
      const elements = reply.elements.slice();
      if (elements[0]?.type === 'at' && elements[0].attrs.id === reply.selfId) elements.shift();
      finish(elements.join('').trim());
    });
    const stopTimer = ctx.setTimeout(() => finish(), 30000);
    const unregister = ctx.on('dispose', () => finish());
  });
}

function parseArgs(mode: PluginConfig['Interaction_mode'], args: string[]) {
  switch (mode) {
    case '2': return { folder: args[0], filename: args[1], image: args[2] };
    case '3': return { filename: args[0], image: args[1] };
    case '4': return { folder: args[0], image: args[1] };
    case '5': return { image: args[0] };
    default: return { filename: args[0], folder: args[1], image: args[2] };
  }
}

export function registerCommands(ctx: Context, config: PluginConfig, log: Logs) {
  const writes = new Set<Promise<unknown>>();
  const records = config.autosavePics
    ? new ImageRecords(path.join(ctx.baseDir, 'data', 'image-save-path', 'image-hash-records.json'))
    : undefined;
  let stopped = false;
  ctx.on('dispose', async () => {
    stopped = true;
    await Promise.allSettled([...writes, records?.dispose()]);
  });

  async function getUrls(session: Session, image?: string) {
    const content = session.quote?.content || image;
    if (!content) {
      await session.send(session.text('.image_save_waitinput'));
      if (stopped) return [];
    }
    const urls = extractUrls(content || await prompt(ctx, session));
    if (!stopped && !urls.length) {
      await session.send(session.text(content ? '.image_save_notfound_image' : '.image_save_invalidimage'));
    }
    return urls;
  }

  ctx.command(`${config.commandName} [参数...]`, { captureQuote: false })
    .option('name', '-n <name:string> 严格指定图片重命名')
    .action(async ({ session, options }, ...args) => {
      const { folder, filename, image } = parseArgs(config.Interaction_mode, args);
      const urls = await getUrls(session, image);
      if (stopped || !urls.length) return;
      if (urls.length > 1 && !config.checkDuplicate) return session.text('.image_save_path_select_prompt');

      const useDefault = ['3', '5'].includes(config.Interaction_mode) || (config.imageSaveMode && !folder);
      let selected = useDefault ? config.savePaths[0] : config.savePaths.find(item => item.name === folder);
      if (!useDefault && !selected) {
        const choices = config.savePaths.map(item => `${item.name}: ${item.path}`).join('\n');
        await session.send(session.text('.image_save_path_invalid') + '\n' + choices);
        if (stopped) return;
        const input = await prompt(ctx, session);
        if (stopped) return;
        selected = config.savePaths.find(item => item.name === input);
        if (!input || !selected) return session.text('.image_save_notselected');
      }
      if (!selected?.path?.trim()) return session.text('.image_save_no_defaultpath');

      const base = filenameFor(session, config, options.name || filename);
      const renamed: string[] = [];
      let notified = false;
      for (const url of urls) {
        if (stopped) return;
        try {
          const { buffer, extension } = await downloadImage(ctx, url, log.warn);
          if (stopped) return;
          const write = saveImage(selected.path, base, extension, buffer, config.checkDuplicate);
          writes.add(write);
          const { target, index } = await write.finally(() => writes.delete(write));
          if (stopped) return;
          log.debug('图片已保存到：' + target);
          if (index) {
            renamed.push(session.text('.image_save_rename', [base, index, extension]));
          } else if (!notified) {
            notified = true;
            await session.send(config.showSavePath ? session.text('.image_save_location', [target])
              : session.text('.image_save_success'));
          }
        } catch (error: unknown) {
          if (stopped) return;
          log.error('保存图片时出错', error);
          await session.send(session.text('.image_save_error', [error instanceof Error ? error.message : String(error)]));
        }
      }
      if (!stopped && renamed.length) await session.send(renamed.join('\n'));
    });

  if (config.command_of_get_link) {
    ctx.command('获取链接 [图片]', { captureQuote: false })
      .action(async ({ session }, image) => {
        const urls = await getUrls(session, image);
        if (stopped || !urls.length) return;
        let message = '图片信息:\n';
        for (const url of urls) {
          try {
            const { extension } = await downloadImage(ctx, url, log.warn);
            if (stopped) return;
            message += `URL: ${url}\nType: ${extension}\nFilename: temp${extension}\n\n`;
          } catch (error: unknown) {
            if (stopped) return;
            log.error('获取图片信息失败', error);
            return session.text('.image_save_failed_get_info');
          }
        }
        await session.send(message);
      });
  }

  if (!records) return;
  ctx.middleware(async (session, next) => {
    const group = config.groupListmapping?.find(item => item.enable && item.groupList === session.channelId);
    if (!group?.defaultsavepath?.trim()) return next();
    for (const url of extractUrls(session.content)) {
      if (stopped) break;
      try {
        const { buffer, extension } = await downloadImage(ctx, url, log.warn);
        if (stopped) break;
        const filename = filenameFor(session, config) + extension;
        const target = await records.observe(session.platform, session.channelId, group.defaultsavepath, filename, buffer, group.count);
        if (!stopped && target) log.debug('图片已保存到：' + target);
      } catch (error: unknown) {
        if (!stopped) log.error('处理图片失败', error);
      }
    }
    return next();
  });
}
