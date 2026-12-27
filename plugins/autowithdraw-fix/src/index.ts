import { Context, Schema, h } from "koishi";
import { createTracker, originKey } from "./tracker";

export const name = "autowithdraw-fix";
export const inject = ["logger"];

export const usage = `
---

<p>在用户撤回指令后，自动撤回机器人的指令响应消息。</p>

---

<h2>注意事项</h2>

<ul>
<li>确保 Koishi 机器人具有撤回消息的权限。</li>
<li><code>withdrawExpire</code> 设置得太小可能会导致插件无法正确撤回消息。</li>
</ul>

---

<h2>灵感来源</h2>
<p>灵感来自这个项目：<a href="https://github.com/Kabuda-czh/koishi-plugin-autowithdraw/" target="_blank">github.com/Kabuda-czh/koishi-plugin-autowithdraw</a></p>

---

目前仅在 onebot 平台测试 实际可用！

已知bug：由于[before send 事件特性](https://koishi.chat/zh-CN/api/core/events.html#%E4%BA%8B%E4%BB%B6-before-send)，发送消息时，无法回显messageId。

这会导致其他插件一直判断为消息发送失败（但实际发送成功）。

---
`;

export const Config =
  Schema.intersect([
    Schema.object({
      enableplatform: Schema.array(String).role('table').default(["onebot",]).description("允许应用的平台。在下列平台之外，本插件不会生效<br>注意 本插件仅在`onebot`平台实测可用，并且`qq`平台无法使用。其他平台可用性未知。"),
    }).description('基础设置'),

    Schema.object({
      withdrawExpire: Schema.number().default(150).description("记录`session.sn`的过期时间 (秒)<br>超出此时间的`session.sn`将被清除记录，不再能找到对应需要撤回的消息ID<br>此时间应该大于用户限定撤回时间，例如`onebot`平台：两分钟`（120秒）`"),
      returntable: Schema.array(Schema.object({
        include: Schema.string().description("关键词"),
      })).role('table').description("`响应内容`包含特定字符时，不进行代理发送<br>即 消息包含下面的任意一个内容时，跳过本插件逻辑"),
    }).description('进阶设置'),

    Schema.object({
      autodeleteMessage: Schema.boolean().default(false).description("定时撤回已经发送的所有消息").experimental(),
    }).description('定时撤回设置'),
    Schema.union([
      Schema.object({
        autodeleteMessage: Schema.const(true).required(),
        autodeleteMessagewithdrawExpire: Schema.number().default(60).description("发送多少秒后 开始消息撤回 (单位：秒)<br>此值应小于`平台限定的撤回时间`，例如`onebot`平台：两分钟`（120秒）`"),
      }),
      Schema.object({}),
    ]),

    Schema.object({
      quoteEnable: Schema.boolean().default(false).description("为发送的消息 强制追加前缀内容<br>可能会有兼容问题，谨慎开启<br>默认效果是强制使用quote回复").experimental(),
    }).description('追加消息前缀'),
    Schema.union([
      Schema.object({
        quoteEnable: Schema.const(true).required(),
        returnquotetable: Schema.array(Schema.object({
          include: Schema.string().description("关键词"),
        })).role('table').description("当`响应内容`包含特定字符时，不进行回复发送，而是使用原始方法<br>注意：一般这里会填入 不支持回复发送 的消息元素关键词").default(
          [
            {
              "include": "<figure"
            },
            {
              "include": "<quote"
            },
            {
              "include": "<audio"
            },
            {
              "include": "<file"
            },
            {
              "include": "<video"
            },
            {
              "include": "<message"
            }
          ]
        ),
        morequoteEnable: Schema.array(Schema.object({
          hModel: Schema.union(['text', 'at', 'sharp', 'quote', 'image', 'audio', 'video', 'file']).description("h函数的使用方法"),
          value: Schema.string().description("传入参数"),
          replacecontent: Schema.boolean().description("是否为变量"),
        })).role('table').default([
          {
            "hModel": "quote",
            "value": "session.messageId",
            "replacecontent": true
          }
        ]).description("自定义消息前缀<br>默认为`引用`功能").experimental(),
      }),
      Schema.object({}),
    ]),

    Schema.object({
      loggerinfo: Schema.boolean().default(false).description("日志调试：一般输出<br>提issue时，请开启此功能 并且提供BUG复现日志").experimental(),
      loggerinfo_content: Schema.boolean().default(false).description("日志调试：代发内容输出(content)<br>非开发者请勿改动").experimental(),
      loggerinfo_setInterval: Schema.boolean().default(false).description("日志调试：20 秒 定时打印 变量-视检<br>非开发者请勿改动").experimental(),
    }).description('调试设置'),
  ]);

interface PluginConfig {
  enableplatform: string[];
  withdrawExpire: number;
  returntable?: { include: string }[];
  autodeleteMessage: boolean;
  autodeleteMessagewithdrawExpire?: number;
  quoteEnable: boolean;
  returnquotetable?: { include: string }[];
  morequoteEnable?: {
    hModel: 'text' | 'at' | 'sharp' | 'quote' | 'image' | 'audio' | 'video' | 'file';
    value: string;
    replacecontent: boolean;
  }[];
  loggerinfo: boolean;
  loggerinfo_content: boolean;
  loggerinfo_setInterval: boolean;
}

export function apply(ctx: Context, config: PluginConfig) {
  const debug = (...args: unknown[]) => {
    if (config.loggerinfo) ctx.logger(`DEV:${name}`).info(args);
  };
  const tracker = createTracker(
    ctx, config.withdrawExpire,
    config.autodeleteMessage ? config.autodeleteMessagewithdrawExpire ?? 60 : undefined,
    (id, error) => ctx.logger.error(`撤回失败，消息 ID: ${id}`, error),
  );

  if (config.loggerinfo) {
    ctx.command('撤回测试').action(async ({ session }) => {
      debug(await session.send(h.quote(session.messageId) + "即时回复111"));
      debug(await session.send("即时回复222"));
      await ctx.sleep(10000).catch(() => {});
      if (!ctx.scope.isActive) return;
      debug(await session.send("延时回复222"));
      if (ctx.scope.isActive) debug(await session.send("延时回复222"));
    });

    if (config.loggerinfo_setInterval) {
      ctx.setInterval(() => debug("原消息关联数", tracker.size), 20000);
    }
  }

  ctx.on("before-send", async (output, options) => {
    const input = options?.session;
    if (!input || input.type === 'send' || !config.enableplatform.includes(input.platform)) return;
    const key = originKey(input);
    const content = output.content;
    if (!key || !content?.trim()) return;
    if (tracker.withdrawn(key)) return true;
    if (config.returntable?.some(item => content.includes(item.include))) return;

    let prefix = '';
    if (config.quoteEnable && !config.returnquotetable?.some(item => content.includes(item.include))) {
      for (const item of config.morequoteEnable ?? []) {
        try {
          const value = item.replacecontent ? new Function('session', `return ${item.value}`)(input) : item.value;
          prefix += h[item.hModel](value);
        } catch (error) {
          ctx.logger.error(`生成前缀 h.${item.hModel} 失败`, error);
        }
      }
    }

    if (config.loggerinfo_content) debug("代发内容", prefix + content);
    const record = tracker.begin(key);
    try {
      const ids = await output.send(prefix + content);
      debug("代发消息编号", ids);
      await tracker.sent(key, record, output, ids ?? []);
    } catch (error) {
      ctx.logger.error("代发或记录回复失败", error);
    }
    // 已尝试代发，不能因回执异常或撤回竞争再走一遍原始发送。
    return true;
  }, true);

  ctx.on("message-deleted", async (session) => {
    if (session.userId === session.selfId || !config.enableplatform.includes(session.platform)) return;
    const key = originKey(session);
    if (key) await tracker.withdraw(key);
  });
}
