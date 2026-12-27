import { registerIirose } from './iirose';
import { registerMedia } from './media';
import { registerMessage } from './message';
import { registerInteraction } from './interaction';
import { registerPlatform } from './platform';
import { clone, Context, h, Logger, Schema, sleep, Session } from 'koishi';
import { } from '@koishijs/assets';
import { } from 'koishi-plugin-puppeteer';
import { } from "koishi-plugin-canvas";

export const name = 'testplugin';
export const inject = {
  required: ['http', 'logger', 'puppeteer', 'database'],
  optional: ['assets', 'cache']
};
const logger = new Logger(name);
export interface Config { }

export const Config: Schema<Config> =
  Schema.intersect([
    Schema.object({
      value1: Schema.union([]).description('在这里添加说明'),
      value2: Schema.union([
        Schema.const('foo'),
        Schema.const('bar').description('选项 2'),
        Schema.const('baz').description('选项 3'),
      ]).role('radio'),
    }).description('分组 1'),
    Schema.object({
      path1: Schema.path(),
      path2: Schema.path({
        filters: ['file', 'directory'],
      }),
    }).description('分组 2'),
  ]);


export function apply(ctx: Context) {
  // 发送云湖 A2UI 语音测试消息
  ctx.command('A2UI消息测试', '发送云湖 A2UI 语音测试消息')
    .action(async ({ session }) => {
      if (!session) return;
      if (session.platform !== 'yunhu') return '该指令仅支持云湖平台';

      await session.send(h('a2ui', {
        content: [
          {
            version: 'v0.9',
            createSurface: {
              surfaceId: 'audio-1789828320832-2k7bc7',
              catalogId: 'https://a2ui.org/specification/v0_9/basic_catalog.json',
              sendDataModel: true,
            },
          },
          {
            version: 'v0.9',
            updateComponents: {
              surfaceId: 'audio-1789828320832-2k7bc7',
              components: [
                {
                  id: 'root',
                  component: 'Column',
                  children: ['player'],
                },
                {
                  id: 'player',
                  component: 'AudioPlayer',
                  url: 'https://yunhu.zhyxulei.top/?url=https%3A%2F%2Fchat-file.jwznb.com%2F96e661bfbd3ad8761ed759c9772be896.mp4',
                  description: '不再曼波',
                },
              ],
            },
          },
        ],
      }));
    });

  // write your plugin here
  const commandName = "消息";

  const command = ctx.command(commandName);
  registerPlatform(ctx, command, logger);
  registerInteraction(ctx, command, logger);
  registerMessage(ctx, command, logger);
  registerMedia(ctx, command, logger);
  registerIirose(ctx, command);
}
