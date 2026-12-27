import { Schema, Context } from 'koishi'
import { registerLogin, type QRCode } from './login'
import { createMarkdown } from './markdown'
import { registerQueries } from './queries'
import { Logins } from './state'

export const inject = {
    optional: ["qrcode"],
    required: ["i18n"]
};
export const name = 'qqq-bot-manager';
export const reusable = false; // 声明此插件不可重用
export const usage = `
---

<p>本插件使用<strong>派生式指令</strong>结构，所有功能均在父级指令 <code>qqqbot</code> 下。</p>

<table>
<thead>
<tr>
<th>父级指令</th>
<th>描述</th>
</tr>
</thead>
<tbody>
<tr>
<td class="command"><code>qqqbot</code></td>
<td>qqbot管理</td>
</tr>
</tbody>
</table>

<table>
<thead>
<tr>
<th>子指令</th>
<th>描述</th>
<th>示例</th>
</tr>
</thead>
<tbody>
<tr>
<td class="command"><code>qqqbot 取消登录</code></td>
<td>取消当前正在进行的登录操作。</td>
<td><code>qqqbot 取消登录</code> 或 <code>qqqbot.取消登录</code></td>
</tr>
<tr>
<td class="command"><code>qqqbot 机器人数据 [天数]</code></td>
<td>查看机器人近日数据</td>
<td><code>qqqbot 机器人数据</code> 或 <code>qqqbot 机器人数据 3</code> (返回最近3天数据)</td>
</tr>
<tr>
<td class="command"><code>qqqbot 查看通知 [数量]</code></td>
<td>查看 QQ 开放平台站内通知信</td>
<td><code>qqqbot 查看通知</code> 或 <code>qqqbot 查看通知 5</code> (返回最近5条通知)</td>
</tr>
<tr>
<td class="command"><code>qqqbot 登录</code></td>
<td>登录 QQ 开放平台后台，用于后续数据查看功能。</td>
<td><code>qqqbot 登录</code> 或 <code>qqqbot.登录</code></td>
</tr>
</tbody>
</table>

<p><strong>注意：</strong>  请使用完整的指令形式，例如 <code>qqqbot.登录</code> 或 <code>qqqbot 机器人数据</code> 等来调用插件功能。</p>

---

<h2>服务依赖</h2>

<p>本插件依赖以下 Koishi 服务：</p>

<table class="dependency-table">
<thead>
<tr>
<th>服务类型</th>
<th>服务名称</th>
<th>说明</th>
</tr>
</thead>
<tbody>
<tr>
<td><strong>必须服务：</strong></td>
<td><code>i18n</code></td>
<td>Koishi 的国际化服务，用于插件文本的本地化支持。</td>
</tr>
<tr>
<td><strong>可选服务：</strong></td>
<td><code>qrcode</code></td>
<td>二维码服务。 <strong>如果需要使用二维码方式显示登录链接， <br>则必须安装并启用 <code>koishi-plugin-qrcode-service-null</code> 插件。<br></strong>  如果未安装或未启用，插件将默认使用文本链接形式提供登录地址。</td>
</tr>
</tbody>
</table>

---

<h2>功能特性</h2>

<ul class="feature-list">
<li><strong>登录 QQ 开放平台后台：</strong>  通过指令获取登录链接或二维码，用户使用手机 QQ 扫码或点击链接完成登录授权，插件将保存登录状态以便后续操作。</li>
<li><strong>查看站内信内容：</strong>  获取并显示 QQ 开放平台站内通知信，方便用户及时了解平台通知。可以指定查看最近的站内信数量。</li>
<li><strong>查看机器人近日数据：</strong>  获取并展示机器人的近日运营数据，包括消息量、用户数、留存率等关键指标。可以指定查看最近的天数。</li>
</ul>

---
`;
export const Config = Schema.intersect([
  // 兼容旧配置，显式填写的新开关优先。
  Schema.transform(Schema.object({ consolelog: Schema.boolean(), debugLogging: Schema.boolean() }),
    (data): { debugLogging?: boolean } => data.debugLogging == null && data.consolelog != null ? { debugLogging: data.consolelog } : {}, true).hidden(),
    Schema.object({
        commandName: Schema.string().default("qqqbot").description("父级指令的名称"),
        logincommandName: Schema.string().default("登录").description("`登录`的指令名称"),
        messagecommandName: Schema.string().default("查看通知").description("`查看站内通知信`的指令名称"),
        botdatacommandName: Schema.string().default("机器人数据").description("`查看机器人数据`的名称"),
        cancellogincommandName: Schema.string().default("取消登录").description("`取消登录`的指令名称"),
    }).description('基础设置'),

    Schema.object({
        onlysessiondirect: Schema.boolean().default(true).description("是否 仅允许私聊使用`登录指令`<br>因为涉及登录信息，私信可以确保数据不暴露给群友<br>请务必注意隐私安全！"),
        qrcodeservice: Schema.boolean().default(false).description("登录地址使用`文本链接` 还是`生成二维码`<br>默认使用文本链接。<br>如果使用二维码请确保`koishi-plugin-qrcode-service-null`插件已经安装并且开启"),
        expireTimeSec: Schema.number().default(180).description("登录链接的超时时间（秒）<br>`开放平台登录二维码默认是180秒失效，请勿随意改动。`"),
        resolvetime: Schema.number().default(3).description("登录状态轮询间隔时间（秒）"),
    }).description('进阶：登录设置'),

    Schema.object({
        isfigurebotdata: Schema.boolean().default(true).description("使用合并转发发送机器人数据，否则累加发送<br>`仅支持onebot适配器`").experimental(),
        botdatanumber: Schema.number().default(7).description("默认返回的最近几天的数据（天）"),
    }).description('进阶：机器人数据设置'),

    Schema.object({
        isfigureQQmessage: Schema.boolean().default(true).description("使用合并转发发送站内信，否则累加发送<br>`仅支持onebot适配器`").experimental(),
        QQmessagenumber: Schema.number().default(3).description("默认返回的站内信数量（条）"),
    }).description('进阶：站内信设置'),

    Schema.object({
        QQQ: Schema.boolean().default(true).description("启用域名大写 以绕过QQ的URL消息限制<br>关闭 则直接发送 原始链接。"),
        rawmarkdown: Schema.boolean().default(false).description("原生markdown回复"),
        debugLogging: Schema.boolean().default(false).description("日志调试模式`日常使用无需开启`"),
    }).description('日志调试选项'),
])

export type Config = ReturnType<typeof Config>
export interface Logs {
    info(message: string): void
    error(message: string): void
}

export function apply(ctx: Context & { qrcode?: QRCode }, config: Config) {
    const logger = ctx.logger(name)
    const logs: Logs = {
        info(message) { if (config.debugLogging) logger.info(message) },
        error(message) { logger.error(message) },
    }
    const logins = new Logins(ctx)
    const markdown = createMarkdown(config, logs)
    ctx.i18n.define("zh-CN",
        {
            commands: {
                [config.commandName]: {
                    description: `qqbot管理`,
                    messages: {}
                },
                [config.logincommandName]: {
                    description: `登录q.qq.com后台`,
                    messages: {
                        "loginplease": `请使用手机QQ 点击链接登录：（{0}秒后过期）\n{1}\n开始验证登录状态...\n如需取消登录请使用指令:\n ${config.commandName}.${config.cancellogincommandName}`,
                        "loginerror": "登录失败：{0}",
                        "logintimeout": "登录超时，请重新登录。",
                        "loginSuccess": "登录成功！\n请使用其他指令以查看后台数据。",
                        "loginSuccess2": "登录成功！\n请使用上方按钮 查看后台数据。",
                        "loginInProgress": "您已经有一个登录请求正在进行中，请稍后重试或使用 {0} 指令取消当前登录。",
                        "loginCancelled": "已取消当前登录请求。",
                    }
                },
                [config.cancellogincommandName]: {
                    description: `取消当前登录q.qq.com后台的操作`,
                },
                [config.messagecommandName]: {
                    description: `查看qqbot站内通知 [数量]`,
                    messages: {
                        "noLogin": "请先登录后再使用此功能。",
                        "fetchMessageError": "获取站内信失败: {0}",
                        "noMessages": "暂无站内信。",
                        "messageList": "站内信列表:\n{0}",
                        "messageItem": "站内信:\n  标题: {0}\n  时间: {1}\n  内容: {2}",
                    }
                },
                [config.botdatacommandName]: {
                    description: `查看qqbot数据 [天数]`,
                    messages: {
                        "noLogin": "请先登录后再使用此功能。",
                        "fetchDataError": "获取机器人数据失败: {0}",
                        "noData": "暂无数据。",
                        "dataDisplay": "机器人数据（{0}）:\n{1}",
                    }
                }
            }
        }
    );
    registerLogin(ctx, config, logins, markdown, logs)
    registerQueries(ctx, config, logins, markdown, logs)
}
