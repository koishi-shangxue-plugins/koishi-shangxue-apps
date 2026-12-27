import { Context, Schema } from 'koishi';

import type { } from 'koishi-plugin-puppeteer';
import type { } from 'koishi-plugin-monetary';
import type { } from 'koishi-plugin-glyph';
import { registerCommands } from './commands';

export const name = 'deer-pipe';
export const inject = {
  required: ['database', 'puppeteer', 'monetary'],
  optional: ['glyph']
};

export const usage = `
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Deer Pipe 插件使用指南</title>
</head>
<body>
<h1>Deer Pipe 插件使用指南</h1>
<h2><a href="https://github.com/koishi-shangxue-plugins/koishi-shangxue-apps/tree/main/plugins/deer-pipe" target="_blank">点我查看README</a></h2>
<details>
<summary>详细的配置项功能列表 </summary>
<h3>签到</h3>
<ul>
<li><strong>指令</strong>: <code>🦌 [艾特用户]</code> 或 <code>鹿管 [艾特用户]</code></li>
<li><strong>作用</strong>: 签到当天，可重复签到，默认上限五次。</li>
<li><strong>示例</strong>: <code>🦌</code>（自己签到） / <code>🦌 @猫猫</code>（帮他鹿）</li>
</ul>
<h3>允许/禁止被鹿</h3>
<ul>
<li><strong>指令</strong>: <code>戴锁</code> 或 <code>脱锁</code></li>
<li><strong>作用</strong>: 允许/禁止别人帮你鹿</li>
<li><strong>示例</strong>: <code>戴锁</code> / <code>脱锁</code></li>
</ul>
<h3>查看签到日历</h3>
<ul>
<li><strong>指令</strong>: <code>看看日历 [艾特用户]</code> 或 <code>查看日历 [艾特用户]</code></li>
<li><strong>作用</strong>: 查看自己或指定用户的签到日历。</li>
<li><strong>示例</strong>: <code>看看日历</code>（查看自己的日历） / <code>看看日历 @猫猫</code>（查看猫猫的日历）</li>
</ul>
<h3>查看排行榜</h3>
<ul>
<li><strong>指令</strong>: <code>鹿管排行榜</code> 或 <code>🦌榜</code></li>
<li><strong>作用</strong>: 查看谁签到最多。</li>
<li><strong>示例</strong>: <code>鹿管排行榜</code></li>
</ul>
<h3>补签</h3>
<ul>
<li><strong>指令</strong>: <code>补🦌 [日期]</code></li>
<li><strong>作用</strong>: 补签到指定日期。例如补签当月的15号。</li>
<li><strong>示例</strong>: <code>补🦌 15</code></li>
</ul>
<h3>取消签到</h3>
<ul>
<li><strong>指令</strong>: <code>戒🦌 [日期]</code></li>
<li><strong>作用</strong>: 取消某天的签到。例如取消签到当月的10号。</li>
<li><strong>示例</strong>: <code>戒🦌 10</code> （若省略<code>10</code>，会取消签到今天的）</li>
</ul>
<h3>购买</h3>
<ul>
<li><strong>指令</strong>: <code>购买</code></li>
<li><strong>作用</strong>: 用于买道具。</li>
<li><strong>示例</strong>: <code>购买 锁</code> 、 <code>购买 钥匙</code></li>
锁可以禁止别人帮你鹿，钥匙可以强制鹿戴锁的人
(暂时就这两个道具 有想法从上面的【问题反馈】提)
</ul>
</details>

---

本插件理想的艾特元素内容是<code>< at id="114514" name="这是名字"/></code>
如果你的适配器的艾特元素是<code>< at id="114514"/></code> 那么排行榜功能就会出现用户ID的内容。
这个时候只需要让用户自己签到一次即可恢复，并且在不同的群签到，会存为对应的用户名称。

---

不支持QQ官方机器人是因为无法收到<code>< at id="ABCDEFG"/></code> 的消息元素

---

本插件支持 monetary·通用货币设置 
你可以把对应的配置项，与其他插件设置为一样的值，以联动使用货币
>  比如你可以[安装 jrys-prpr](/market?keyword=jrys-prpr) ，
>  
>  然后把 currency 配置项改为 jrys-prpr 一样的值（默认jrysprpr），
>  
>  以实现【在 jrys-prpr 签到获得的可以在本插件使用】的效果。
</body>
</html>

---

本插件的排行榜用户昵称可以通过 [callme](/market?keyword=callme) 插件自定义
在未指定 callme 插件的名称的时候，默认使用 适配器的username，或者userid
`;

export const Config = Schema.intersect([
  // 兼容旧配置，显式填写的新开关优先。
  Schema.transform(Schema.object({ logInfo: Schema.boolean(), debugLogging: Schema.boolean() }),
    (data): { debugLogging?: boolean } => data.debugLogging == null && data.logInfo != null ? { debugLogging: data.logInfo } : {}, true).hidden(),
  Schema.object({
    maximum_helpsignin_times_per_day: Schema.number().description('每日帮助别人签到次数上限（不受重复签到开关控制）').default(5).min(1),
    enable_deerpipe: Schema.boolean().description('开启后，允许重复签到<br>关闭后就没有重复签到的玩法').default(false),
    maximum_times_per_day: Schema.number().description('每日签到次数上限`小鹿怡..什么伤身来着`').default(3).min(1),
    enable_blue_tip: Schema.boolean().description('开启后，签到后会返回补签玩法提示').default(false),
  }).description('基础设置'),

  Schema.object({
    delete_message_after_signin: Schema.boolean().description('开启后，会撤回签到消息。').default(false),
  }).description('进阶设置'),
  Schema.union([
    Schema.object({
      delete_message_after_signin: Schema.const(true).required(),
      delete_message_time: Schema.number().description('发送消息若干秒后撤回。（单位：秒）').default(30).min(10).max(120).step(1).role('slider'),
    }),
    Schema.object({
      delete_message_after_signin: Schema.const(false),
    }),
  ]),

  Schema.object({
    leaderboard_people_number: Schema.number().description('签到次数·排行榜显示人数').default(15).min(3),
    enable_allchannel: Schema.boolean().description('开启后，排行榜将展示全部用户排名`关闭则仅展示当前频道的用户排名`').default(false),
    Reset_Cycle: Schema.union(['每月', '不重置']).default("每月").description("签到数据重置周期。（相当于重新开始排名）"),
  }).description('签到次数·排行榜设置'),

  Schema.object({
    currency: Schema.string().default('default').description('monetary 的 currency 字段'),
    cost: Schema.object({
      checkin_reward: Schema.array(Schema.object({
        command: Schema.union(['鹿', "鹿@用户", '补鹿', '戒鹿', "补鹿@用户", "戴锁"]).description("交互指令"),
        cost: Schema.number().description("货币变动"),
      })).role('table').description('【获取硬币】本插件指令的货币变动').default(
        [
          {
            "command": "鹿",
            "cost": 100
          },
          {
            "command": "鹿@用户",
            "cost": 150
          },
          {
            "command": "补鹿",
            "cost": -100
          },
          {
            "command": "戒鹿",
            "cost": -100
          },
          {
            "command": "补鹿@用户",
            "cost": -500
          },
          {
            "command": "戴锁",
            "cost": -100
          }
        ]
      ),
      store_item: Schema.array(Schema.object({
        item: Schema.string().description("物品名称"),
        cost: Schema.number().description("货币变动"),
      })).role('table').default([{ "item": "锁", "cost": -50 }, { "item": "钥匙", "cost": -250 }]).description('【购买】商店道具货价表'),
    }).collapse().description('货币平衡设置——**默认价格表**<br>涉及游戏平衡，谨慎修改'),
    special_cost: Schema.dict(Schema.object({
      checkin_reward: Schema.array(Schema.object({
        command: Schema.union(['鹿', "鹿@用户", '补鹿', '戒鹿', "补鹿@用户", "戴锁"]).description("交互指令"),
        cost: Schema.number().description("货币变动"),
      })).role('table').description('【获取硬币】本插件指令的货币变动').default(
        [
          {
            "command": "鹿",
            "cost": 100
          },
          {
            "command": "鹿@用户",
            "cost": 150
          },
          {
            "command": "补鹿",
            "cost": -100
          },
          {
            "command": "戒鹿",
            "cost": -100
          },
          {
            "command": "补鹿@用户",
            "cost": -500
          },
          {
            "command": "戴锁",
            "cost": -100
          }
        ]
      ),
      store_item: Schema.array(Schema.object({
        item: Schema.string().description("物品名称"),
        cost: Schema.number().description("货币变动"),
      })).role('table').default([{ "item": "锁", "cost": -50 }, { "item": "钥匙", "cost": -250 }]).description('【购买】商店道具货价表'),
    })).role('table').description('货币平衡设置——**特殊价格表**<br>需在`store_item`右侧白框填入`用户ID`或者`频道ID`<br>涉及游戏平衡，谨慎修改')
  }).description('monetary·通用货币设置'),

  Schema.object({
    useFont: Schema.boolean().description('使用自定义字体').default(false),
  }).description('渲染-字体设置'),
  Schema.union([
    Schema.object({
      useFont: Schema.const(true).required(),
      fontName: Schema.dynamic('glyph.fonts').description("渲染使用的字体（包含emoji）。<br>选择要使用的字体，若渲染功能正常，请不要修改此项！<br>需要安装 koishi-plugin-glyph 插件才能使用此功能。<br>**注意**: 动态配置项在开发模式下不显示选项，请在生产模式下查看。"),
    }),
    Schema.object({}),
  ]),

  Schema.object({
    calendarImagePreset1: Schema.union([
      Schema.const('0').description('自定义路径（参见下方的路径选择配置项）'),
      Schema.const('1').description('鹿管（默认-预设1）'),
      Schema.const('2').description('心奈（预设2）'),
    ]).role('radio').description("日历图片预设1-背景图").default("1"),
    calendarImagePreset2: Schema.union([
      Schema.const('0').description('自定义路径（参见下方的路径选择配置项）'),
      Schema.const('1').description('红勾（默认-预设1）'),
      Schema.const('2').description('壹佰分盖章（预设2）'),
    ]).role('radio').description("日历图片预设2-完成符号").default("1"),
  }).description('渲染-背景设置'),
  Schema.union([
    Schema.object({
      calendarImagePreset1: Schema.const("0").required(),
      calendarImagePath1: Schema.path({ filters: ['file'] }).description('日历每日背景图像路径（请选择图片）<br>使用方法详见[readme](https://github.com/koishi-shangxue-plugins/koishi-shangxue-apps/tree/main/plugins/deer-pipe)').experimental(),
    }),
    Schema.object({
    }),
  ]),
  Schema.union([
    Schema.object({
      calendarImagePreset2: Schema.const("0").required(),
      calendarImagePath2: Schema.path({ filters: ['file'] }).description('日历每日完成标志路径（请选择图片）<br>使用方法详见[readme](https://github.com/koishi-shangxue-plugins/koishi-shangxue-apps/tree/main/plugins/deer-pipe)').experimental(),
    }),
    Schema.object({
    }),
  ]),

  Schema.object({
    debugLogging: Schema.boolean().description('启用调试日志输出模式').default(false).experimental(),
  }).description('开发者选项'),
]);

export interface DeerPipeTable {
  userid: string;
  username: string;
  channelId: string[];
  recordtime: string;
  checkindate: string[];
  totaltimes: number;
  helpsignintimes: string;
  allowHelp: boolean;
  itemInventory: string[];
}

declare module 'koishi' {
  interface Tables {
    deerpipe: DeerPipeTable;
  }
}

export type PluginConfig = ReturnType<typeof Config>;

export async function apply(ctx: Context, config: PluginConfig) {
  ctx.on('ready', async () => {
    ctx.model.extend('deerpipe', {
      userid: 'string', // 用户ID
      username: 'string', // 名字。用于排行榜
      channelId: 'list', // 频道ID数组，用于支持多个群组
      recordtime: 'string', // 最新签到的年月，用于记录更新
      allowHelp: 'boolean', // 是否允许被别人帮助签到，默认为 true
      checkindate: 'list', // 当前月份的签到的日期号
      helpsignintimes: 'string', // 每日签到帮助人数，格式【日期=人数】
      totaltimes: 'integer', // 鹿管签到总次数。用于排行榜
      itemInventory: 'list',    // 道具清单，记录该玩家拥有的道具
    }, {
      primary: ['userid'],
    });
    const zh_CN_default = {
      commands: {
        "戴锁": {
          description: "允许/禁止别人帮你鹿",
          messages: {
            "tip": "你已经{0}别人帮助你签到。",
            "notfound": "用户未找到，请先进行签到。",
            "no_item": "你没有道具【锁】，无法执行此操作。\n请使用指令：购买 锁",
            "no_balance": "余额不足，无法执行此操作。当前余额为 {0}。",
            "successtip": "操作成功！{0}别人帮你鹿，消耗道具【锁】，当前余额为 {1}。",
          }
        },
        "鹿": {
          description: "鹿管签到",
          messages: {
            "Already_signed_in": "今天已经签过到了，请明天再来签到吧~",
            "Help_sign_in": "你成功帮助 {0} 签到！获得 {1} 点货币。",
            "invalid_input_user": "请艾特指定用户。\n示例： 🦌  @用户",
            "invalid_userid": "不可用的用户，请换一个用户帮他签到吧~",
            "enable_blue_tip": "还可以帮助未签到的人签到，以获取补签次数哦！\n使用示例： 鹿  @用户",
            "Sign_in_success": " 你已经签到{0}次啦~ 继续加油咪~\n本次签到获得 {1} 点货币。",
            "not_allowHelp": "该用户已禁止他人帮助签到。",
            "use_key_to_help": "你使用了一个【钥匙】打开了 {0} 的锁！（仅本次）"
          }
        },
        "帮鹿": {
          description: "鹿管签到",
          messages: {
            "Already_signed_in": "今天已经签过到了，请明天再来签到吧~",
            "Help_sign_in": "你成功帮助 {0} 签到！获得 {1} 点货币。",
            "invalid_input_user": "请艾特指定用户。\n示例： 🦌  @用户",
            "invalid_userid": "不可用的用户，请换一个用户帮他签到吧~",
            "enable_blue_tip": "还可以帮助未签到的人签到，以获取补签次数哦！\n使用示例： 鹿  @用户",
            "Sign_in_success": " 你已经签到{0}次啦~ 继续加油咪~\n本次签到获得 {1} 点货币。",
            "not_allowHelp": "该用户已禁止他人帮助签到。",
            "use_key_to_help": "你使用了一个【钥匙】打开了{0}的锁！"
          }
        },
        "看鹿": {
          description: "查看用户签到日历",
          messages: {
            "invalid_input_user": "请艾特指定用户。\n示例： 🦌  @用户",
            "invalid_userid": "不可用的用户，请换一个用户帮他签到吧~",
            "notfound": "未找到该用户的签到记录。",
            "balance": "你当前的货币点数余额为：{0}"
          }
        },
        "鹿管排行榜": {
          description: "查看签到排行榜",
          messages: {
            //"Leaderboard_title": "{0}月鹿管排行榜"
          }
        },
        "补鹿": {
          description: "补签某日",
          messages: {
            "No_record": "暂无你的签到记录哦，快去签到吧~",
            "invalid_day": "日期不正确或未到，请输入有效的日期。\n示例： 补🦌  1",
            "Already_resigned": "你已经补签过{0}号了。",
            "Resign_success": " 你已成功补签{0}号。点数变化：{1}",
            "help_others_Resign_success": " 你已成功补签{0}号。",
            "help_others_Resign_success_cost": " 点数变化：{0}",
            "Insufficient_balance": "货币点数不足。快去帮别人签到获取点数吧",
            "maximum_times_per_day": "{0}号的签到次数已经达到上限 {1} 次，请换别的日期补签吧\~"
          }
        },
        "戒鹿": {
          description: "取消某日签到",
          messages: {
            //"Cancel_sign_in_confirm": "你确定要取消{0}号的签到吗？请再次输入命令确认。",
            "invalid_day": "日期不正确，请输入有效的日期。\n示例： 戒🦌  1",
            "Cancel_sign_in_success": " 你已成功取消{0}号的签到。点数变化：{1}",
            "No_sign_in": "你没有在{0}号签到。",
            "insufficient_currency": "你的余额不足以戒鹿。"
          }
        }
      }
    };
    ctx.i18n.define("zh-CN", zh_CN_default);
    function logInfo(message: unknown) {
      if (config.debugLogging) {
        ctx.logger.info(message);
      }
    }
    await registerCommands(ctx, config, ctx.logger, logInfo);
  })
}
