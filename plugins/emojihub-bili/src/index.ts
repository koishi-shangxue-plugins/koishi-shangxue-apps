import { Context, h, Session } from "koishi";
import { Config, usage } from "./config";
import { logInfo, logError, logInfoformat, remember, replacePlaceholders } from "./utils";
import { determineImagePath, getRandomEmojiHubCommand, listAllCommands, } from "./core";
import { markdown, command_list_markdown, sendmarkdownMessage } from "./markdown";
import { registerResources } from './resources';
import { readImageSize } from "./canvas-source";
import { registerLocalImageProxyRoute } from "./media-proxy";

import { } from '@koishijs/assets';
import { } from '@koishijs/plugin-server';
import { registerAutomatic } from "./automatic";
import { scheduleRecall } from "./receipts";
import { } from "koishi-plugin-canvas";

export const inject = {
  required: ['server'],
  optional: ['canvas', 'assets']
};

export const name = 'emojihub-bili';
export const reusable = true;

export { Config, usage };

export function apply(ctx: Context, config: Config) {
  const emojihub_bili_codecommand = config.emojihub_bili_command;
  const resources = registerResources(ctx, config.downloadConcurrency ?? 4, logError);
  registerLocalImageProxyRoute(ctx);
  async function getLocalImageSize(canvasSource: string) {
    if (!ctx.canvas) throw new Error('canvas service not available');
    logInfo(config, `获取本地图片尺寸，canvasSource: ${canvasSource}`);
    return readImageSize(ctx, canvasSource);
  }

  async function resolveAssetsUrlForMarkdown(imageUrl: string, imagePath?: string) {
    if (!ctx.assets) throw new Error('assets service not available');
    const localTarget = imageUrl || imagePath;
    const transformed = await ctx.assets.transform(String(h.image(localTarget)));
    const match = transformed.match(/<img\s+src="([^"]+)"/i);
    if (!match?.[1]) throw new Error(`assets.transform did not return an image url: ${transformed}`);
    return h.unescape(match[1]);
  }

  ctx.i18n.define("zh-CN",
    {
      commands: {
        [emojihub_bili_codecommand]: {
          description: `表情包功能`,
          messages: {
            "notfound_txt": "ERROR！找不到文件或文件为空！指令：{0}",
            "List_of_emojis": "可用的表情包指令：{0}",
            "notallowednum": `{0}次超出单次返回最大值\n请使用指令：{1} -n {2}`,
          }
        },
        [config.emojihub_onemore]: {
          description: `触发上次的表情包`,
          messages: {
            "nocommand": `没有找到上一个命令，请先执行一个命令！\n➣例如： ${config.emojihub_randompic}`,
          }
        },
        [config.emojihub_randompic]: {
          description: `从全部表情包里随机抽`,
          messages: {
            "noemoji": "没有任何表情包配置，请检查插件配置项！",
          }
        }
      }
    }
  );

  const lastCommandByChannel = new Map<string, string>();
  ctx.on("dispose", () => lastCommandByChannel.clear());
  const getIdentifier = (session: Session) => JSON.stringify([
    session.bot.sid,
    config.repeatCommandDifferentiation === 'userId' ? session.userId : session.channelId,
  ]);

  function updateLastCommand(differentiationID: string, command: string) {
    remember(lastCommandByChannel, differentiationID, command);
    logInfo(config, '记录到command为： ' + command + ' 区别ID： ' + differentiationID);
  }

  async function sendMultipleEmojis(session: Session, command: string, num: number) {
    const maxAllowed = config.maxexecutetime || 10; // 使用配置中的最大数量，默认为10
    if (num > maxAllowed) {
      await session.send(h.text(session.text(`commands.${emojihub_bili_codecommand}.messages.notallowednum`, [num, command, maxAllowed])));
      return; // 不继续执行
    }
    const numToSend = Math.min(num || 1, maxAllowed); // 确定要发送的数量，不超过最大值
    for (let i = 0; i < numToSend && !resources.disposed; i++) {
      // 如果是“再来一张”指令，则需要特殊处理
      if (command === config.emojihub_onemore) {
        const identifier = getIdentifier(session);
        const lastCommand = lastCommandByChannel.get(identifier);
        if (lastCommand) {
          await session.execute(lastCommand);
        } else {
          await session.send(session.text(".nocommand"));
          return; // 如果没有上一个命令，则直接返回，不再继续循环
        }
      } else {
        // 对于其他指令，直接执行
        await session.execute(command);
      }
    }
  }

  ctx.command(`${config.emojihub_bili_command} [page:number]`)
    .action(async ({ session, args }) => {
      const txtCommandList = listAllCommands(config);
      logInfo(config, `指令列表txtCommandList：  ` + txtCommandList);

      if ((session.platform === "qq" || session.platform === "qqguild") && config.markdown_button_mode === "raw") {
        // 翻页按钮通过命令的第一个参数携带页码
        const page = Number(args?.[0]) || 1;
        const markdownMessage = command_list_markdown(ctx, session, config, emojihub_bili_codecommand, page);
        await sendmarkdownMessage(ctx, session, markdownMessage, config);
      } else {
        const commandText = txtCommandList.join('\n');
        await session.send(h.text(session.text(`commands.${emojihub_bili_codecommand}.messages.List_of_emojis`, [`\n${commandText}`])));
      }
    });

  ctx.on('ready', () => {
    config.MoreEmojiHubList.forEach(({ command, source_url }) => {
      ctx.command(`${config.emojihub_bili_command}/${command} [local_picture_name...]`)
        .example(`${command} 关键词1 关键词2 关键词3`)
        .option('numpics', `-n <numpics:number> 指定返回数量`)
        .action(async ({ session, options }, ...local_picture_name) => {
          if (options?.numpics) {
            await sendMultipleEmojis(session, `${command} ${local_picture_name.join(' ')}`.trim(), options.numpics);
            return;
          }
          const imageResult = await determineImagePath(source_url, config, session.channelId, command, ctx, local_picture_name);

          if (resources.disposed) return;
          if (!imageResult.imageUrl) {
            await session.send(h.text(session.text(`commands.${emojihub_bili_codecommand}.messages.notfound_txt`, [command])));
            return;
          }

          // 根据 config.repeatCommandDifferentiation 的值选择合适的 ID
          const identifier = getIdentifier(session);
          updateLastCommand(identifier, command);

          try {
            let ids: string[];
            if ((session.platform === "qq" || session.platform === "qqguild") && (config.markdown_button_mode === "raw")) {
              if (imageResult.isLocal) {
                const imageSize = imageResult.imageUrl ? await getLocalImageSize(imageResult.imageUrl) : undefined;
                if (resources.disposed) return;
                const assetsUrl = await resolveAssetsUrlForMarkdown(imageResult.imageUrl, imageResult.imagePath);
                logInfo(config, `[assets] converted local image to url: ${assetsUrl}`);
                const message = await markdown(ctx, session, command, assetsUrl, config, imageResult.imageUrl, imageSize);
                ids = await sendmarkdownMessage(ctx, session, message, config);
              } else {
                const message = await markdown(ctx, session, command, imageResult.imageUrl, config);
                ids = await sendmarkdownMessage(ctx, session, message, config);
              }
            } else {
              if (imageResult.isLocal) {
                const format = config.localPictureToName;
                logInfo(config, imageResult.imageUrl)
                // 格式化文件大小
                const fileSizeKB = (imageResult.imageSize / 1024).toFixed(2);
                const fileSizeMB = (imageResult.imageSize / (1024 * 1024)).toFixed(2);
                const formattedSize = imageResult.imageSize < 1024 * 1024 ? `${fileSizeKB} KB` : `${fileSizeMB} MB`;
                // 格式化时间
                const formattedTime = imageResult.imageTime.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).replace(/\//g, '-');

                const imageBuffer = Buffer.from((await ctx.http.file(imageResult.imageUrl)).data);
                if (resources.disposed) return;
                const base64Data = imageBuffer.toString('base64');

                const assetsUrl = `data:image/png;base64,${base64Data}`;
                const context = {
                  IMAGE: h.image(assetsUrl),
                  NAME: imageResult.imageName,
                  TIME: formattedTime,
                  SIZE: formattedSize,
                  PATH: imageResult.imagePath,
                };
                const messageContent = replacePlaceholders(format, context);
                logInfo(config, "变量替换本地文件名称，messageContent：", messageContent)
                ids = await session.send(h.unescape(`${messageContent}`.replace(/\\n/g, '\n')));
              } else {
                ids = await session.send(h.image(imageResult.imageUrl));
              }
            }
            scheduleRecall(ctx, config, session.bot, session.channelId, ids);
          } catch (error) {
            logError(`发送图片失败：${error}`);
          }
        });
    })
  });

  ctx.command(`${config.emojihub_bili_command}/${config.emojihub_onemore}`)
    .action(async ({ session, options }) => {
      const identifier = getIdentifier(session);
      const lastCommand = lastCommandByChannel.get(identifier);

      logInfo(config, '尝试在区分ID ' + identifier + ' 中执行最后一个命令： ' + lastCommand);
      if (lastCommand) {
        await session.execute(`${lastCommand}`);
      } else {
        await session.send(session.text(".nocommand"));
      }
    });

  ctx.command(`${config.emojihub_bili_command}/${config.emojihub_randompic}`)
    .action(async ({ session, options }) => {

      const randomEmojiHubCommand = getRandomEmojiHubCommand(config);
      if (randomEmojiHubCommand) {
        await session.execute(randomEmojiHubCommand);
        logInfoformat(config, session.channelId, randomEmojiHubCommand, config.emojihub_randompic);
        return;
      } else {
        await session.send(session.text(".noemoji"));
      }
    });

  registerAutomatic(ctx, config);
}
