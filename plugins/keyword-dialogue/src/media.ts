import { type Context, h, type Logger, type Session } from 'koishi';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { channelName } from './store';
import type { Config, Options, ReplyGroup, ReplyItem } from './index';

export function createMedia(ctx: Context, config: Config, signal: AbortSignal, logger: Logger, logInfo: (message: unknown) => void) {
  async function parseReplyContent(reply: string, root: string, session: Session, options: Options): Promise<ReplyGroup> {
    const elements = h.parse(reply);
    logInfo('Parsed elements:  ');
    logInfo(elements);

    const replyData: ReplyGroup = [];
    for (const element of elements) {
      let item: ReplyItem | null = null;
      const replyway = options.forward?.toString() || config.MultisegmentAdditionRecoveryEffect;

      if (element.type === 'img' || element.type === 'image') {
        let localPath: string;
        switch (config.picture_save_to_local_send) {
          case '1':
            localPath = element.attrs.src;
            break;
          case '2':
          case '3':
            localPath = await downloadImage(element.attrs.src, root, session, !!options.global);
            break;
          case '4':
            localPath = await downloadImageAsBase64(element.attrs.src);
            break;
          default:
            localPath = element.attrs.src;
        }
        item = { type: 'image', text: localPath, fileSize: element.attrs.fileSize, replyway };
      } else if (element.type === 'text') {
        item = { type: 'text', text: element.attrs.content, replyway };
      } else if (element.type === 'at') {
        item = { type: 'at', text: element.attrs.id, replyway };
      } else if (element.type === 'audio') {
        item = { type: 'audio', text: element.attrs.src || element.attrs.url, replyway };
      } else if (element.type === 'video') {
        item = { type: 'video', text: element.attrs.src, replyway };
      } else if (element.type === 'mface') {
        item = { type: 'mface', text: element.attrs.url || "无法获取该 mface 的图片链接", replyway };
      } else {
        // 对于未知类型，将原始回复内容作为文本处理
        item = { type: 'unknown', text: h.select([element], 'text').map(e => e.attrs.content).join(''), replyway };
      }

      if (item) {
        replyData.push(item);
      }
    }
    return replyData;
  }

  async function downloadImage(url: string, root: string, session: Session, global: boolean): Promise<string> {
    const dir = path.join(root, global ? 'global' : channelName(session.channelId));
    const file = path.join(dir, randomUUID() + '.' + config.defaultImageExtension);
    const data = await ctx.http.get<ArrayBuffer>(url, { responseType: 'arraybuffer', signal });
    signal.throwIfAborted();
    await mkdir(dir, { recursive: true });
    await writeFile(file, Buffer.from(data), { signal });
    return pathToFileURL(file).href;
  }

  async function downloadImageAsBase64(imagePath: string): Promise<string> {
    try {
      if (imagePath.startsWith('http://') || imagePath.startsWith('https://')) {
        const response = await ctx.http.get<ArrayBuffer>(imagePath, { responseType: 'arraybuffer', signal });
        return Buffer.from(response).toString('base64');
      }
      const file = imagePath.startsWith('file:') ? fileURLToPath(imagePath) : imagePath;
      return await readFile(file, { encoding: 'base64', signal });
    } catch (error) {
      if (!signal.aborted) logger.error('图片转码失败', error);
      throw error;
    }
  }

  async function formatReply(reply: ReplyItem, forwardreturn = false): Promise<h | string> {
    let formattedReply: h | string;
    if (reply.type === 'image') {
      if (config.picture_save_to_local_send === '3') {
        const base64fileData = await downloadImageAsBase64(reply.text);
        formattedReply = h.image('data:image/png;base64,' + base64fileData);
      } else if (config.picture_save_to_local_send === '4') {
        formattedReply = h.image('data:image/png;base64,' + reply.text);
      } else {
        formattedReply = h.image(reply.text);
      }
    } else if (reply.type === 'mface') {
      formattedReply = h.image(reply.text);
    } else if (reply.type === 'text') {
      formattedReply = h.text(reply.text);
    } else if (reply.type === 'audio') {
      formattedReply = h.audio(reply.text);
    } else if (reply.type === 'video') {
      formattedReply = h.video(reply.text);
    } else if (reply.type === 'at') {
      formattedReply = h.at(reply.text);
    } else { // unknown
      formattedReply = reply.text;
    }
    const returnformatReply = forwardreturn ? h('message', {}, formattedReply) : formattedReply;
    logInfo("returnformatReply:");
    logInfo(returnformatReply);
    return returnformatReply;
  }

  return { parseReplyContent, formatReply };
}
