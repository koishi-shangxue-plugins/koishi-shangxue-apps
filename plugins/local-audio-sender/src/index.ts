import type { Context } from 'koishi';
import { Schema, Logger, h } from 'koishi';
import { pathToFileURL } from 'node:url';
import { createAudioList } from './library';
import * as path from 'node:path';

export const name = 'local-audio-sender';
export const usage = `
通过指令进行语音发送

支持本地文件夹的搜索语音（基于文件名）

---

filepath 处可以填入的内容有：
- 文件夹绝对路径（该文件夹下有音频文件）
- 音频文件绝对路径
- TXT文件绝对路径（每一行都是网络URL 或者 本地音频文件的绝对路径（不带file:///））
- 网络URL（音频直链）

---
<code>

本插件默认提供了一些其他地址的音频内容

在此鸣谢
- https://github.com/MIKUKANO/yunzai--js/tree/main/
- https://www.gamekee.com/ba/

</code>
`;

export const Config = Schema.intersect([
  // 兼容旧配置，显式填写的新开关优先。
  Schema.transform(Schema.object({ enableLogging: Schema.boolean(), debugLogging: Schema.boolean() }),
    (data): { debugLogging?: boolean } => data.debugLogging == null && data.enableLogging != null ? { debugLogging: data.enableLogging } : {}, true).hidden(),
    Schema.object({
        Fcommand: Schema.string().description('父级指令').default("local-audio-sender"),
        table2: Schema.array(Schema.object({
            command: Schema.string().description('指令名称'),
            filepath: Schema.string().description('资源地址'),
        })).role('table').description('子指令注册表').default(
            [
                {
                    "command": "语音网络URL示例",
                    "filepath": "https://cdnimg-v2.gamekee.com/wiki2.0/images/w_0/h_0/829/43637/2022/6/16/69231.wav"
                },
                {
                    "command": "atri",
                    "filepath": path.join(__dirname, '../txt/atri.txt')
                },
                {
                    "command": "泉奈",
                    "filepath": path.join(__dirname, '../txt/泉奈.txt')
                },
            ]
        ),
    }).description('基础配置'),
    Schema.object({
        recursiveSearch: Schema.boolean().default(false).description("本地文件夹递归搜索（搜索该文件夹下的所有子文件夹）").experimental(),
        fuzzyMatch: Schema.boolean().default(true).description("本地文件夹音频文件名称模糊匹配<br>若匹配到多个结果 会随机从中选一个").experimental(),
        debugLogging: Schema.boolean().default(false).description("日志调试模式"),
    }).description('调试设置'),
]);

// 应用插件
export type PluginConfig = ReturnType<typeof Config>;

export function apply(ctx: Context, config: PluginConfig) {
    const getFileList = createAudioList(ctx, config.recursiveSearch);
    const loggerinfo = (message: string) => {
        if (config.debugLogging) {
            ctx.logger.info(message);
        }
    };

    ctx.command(`${config.Fcommand}`, '发送指定或随机音频文件').alias("发送音频")

    config.table2.forEach(entry => {
        ctx.command(`${config.Fcommand}/${entry.command} [filename]`, `发送${entry.command}音频`)
            .action(async ({ session }, filename) => {
                try {
                    const files = await getFileList(entry.filepath);
                    if (!ctx.scope.isActive) return;
                    let targetFile: string | undefined;

                    if (filename) {
                        let matchedFiles;
                        if (config.fuzzyMatch) {
                            // 模糊匹配
                            matchedFiles = files.filter(file => path.basename(file, path.extname(file)).includes(filename));
                        } else {
                            // 精确匹配
                            matchedFiles = files.filter(file => path.basename(file, path.extname(file)) === filename);
                        }

                        if (matchedFiles.length > 0) {
                            targetFile = matchedFiles[Math.floor(Math.random() * matchedFiles.length)];
                        }
                    } else {
                        // 随机选择
                        targetFile = files[Math.floor(Math.random() * files.length)];
                    }

                    if (targetFile) {
                        if (/^https?:\/\//i.test(targetFile)) {
                            await session.send(h.audio(targetFile));
                        } else {
                            await session.send(h.audio(pathToFileURL(targetFile).href));
                        }
                        loggerinfo(`发送文件: ${targetFile}`);
                    } else {
                        await session.send('未找到匹配的音频文件。');
                    }
                } catch (e) {
                    if (!ctx.scope.isActive) return;
                    ctx.logger.warn("发送失败：" + (e instanceof Error ? e.stack : String(e)));
                    await session.send('发送音频文件时出现错误。');
                }
            });
    });
}
