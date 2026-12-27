import { Context, h, Logger, sleep, Session, Command } from 'koishi';

export function registerMessage(ctx: Context, command: Command, logger: Logger) {
  command
    .subcommand('.prompt [id]')
    .action(async ({ session }, id) => {

      if (!session) return;
      const file = await ctx.http.file("file:///D:/Pictures/meme/fox/0242a0f2d7ca7bcbe9cc0c3af8096b63f624a83b.jpg");
      const filedata = await file.data;
      const filemime = await file.type;
      const base64data = await Buffer.from(filedata).toString("base64");
      await session.send([
        h.image(`data:${filemime};base64,` + base64data),
        "请发送文本"
      ]);

      const a = await session.prompt(30 * 1000);
      await session.send(a);
      return;
    });

  command
    .subcommand('.base [id]')
    .action(async ({ session }, id) => {

      if (!session) return;
      const file = await ctx.http.file("file:///D:/Pictures/meme/fox/0242a0f2d7ca7bcbe9cc0c3af8096b63f624a83b.jpg");
      const filedata = await file.data;
      const filemime = await file.type;
      const base64data = await Buffer.from(filedata).toString("base64");
      await session.send(h.image(`data:${filemime};base64,` + base64data));
      return;
    });

  command
    .subcommand('.bot [id]')
    .action(async ({ session }, id) => {

      if (!session) return;
      const guildId = session.guildId;
      if (!guildId) return;
      const aaa = session.bot.getGuildMemberIter(guildId);
      ctx.logger.info(aaa);
      return;
    });

  command
    .subcommand('.sendPrivateMessage [id]')
    .action(async ({ session }, id) => {

      if (!session) return;
      const userId = session.userId;
      if (!userId) return;
      const aaa = session.bot.sendPrivateMessage(userId, "你好啊！私聊消息！");
      ctx.logger.info(aaa);
      return;
    });

  command
    .subcommand('.撤回')
    .action(async ({ session }) => {

      if (!session) return;
      const aaa = await session.send("即将执行撤回。。。");
      ctx.logger.info(aaa);
      const channelId = session.channelId;
      if (!channelId) return;
      const bbb = await session.bot.deleteMessage(channelId, aaa[0]);
      ctx.logger.info(bbb);
      return;
    });

  command
    .subcommand('.getGuild')
    .action(async ({ session }) => {

      if (!session) return;
      const channelId = session.channelId;
      ctx.logger.info(channelId);
      if (!channelId) return;
      const aaa = await session.bot.getGuild(channelId);
      ctx.logger.info(aaa);
      return;
    });

  command
    .subcommand('.编辑消息.md')
    .action(async ({ session }) => {

      if (!session) return;
      const aaa = await session.send(h.text("你好，这是编辑之前的消息。"));
      await sleep(3 * 1000);
      const channelId = session.channelId;
      if (!channelId) return;
      await session.bot.editMessage(channelId, aaa[0], h("markdown", "# 你好\n## 你好啊"));
      await session.send(h.text("我已经编辑完毕"));
      return;
    });

  command
    .subcommand('.编辑消息.图片')
    .action(async ({ session }) => {

      if (!session) return;
      const aaa = await session.send(h.text("你好，这是编辑之前的消息。"));
      await sleep(3 * 1000);
      const channelId = session.channelId;
      if (!channelId) return;
      await session.bot.editMessage(channelId, aaa[0], h.image("https://i1.hdslb.com/bfs/archive/ea9dc9d2d716280b673a3bd5eb21023b3a2ed2b3.jpg"));
      await session.send(h.text("我已经编辑完毕"));
      return;
    });

  command
    .subcommand('.编辑消息.文字')
    .action(async ({ session }) => {

      if (!session) return;
      const aaa = await session.send(h.text("你好，这是编辑之前的消息。"));
      await sleep(3 * 1000);
      const channelId = session.channelId;
      if (!channelId) return;
      await session.bot.editMessage(channelId, aaa[0], "你好，这是编辑以后的消息。");
      await session.send(h.text("我已经编辑完毕"));
      return;
    });

  command
    .subcommand('.html')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(h("yunhu:html", "<h1>你好</h1>"));
      await session.send(h("html", "<h1>你好</h1>"));
      return;
    });

  command
    .subcommand('.a')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(h("a", "https://iirose.com/"));
      return;
    });

  command
    .subcommand('.del')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(h("del", "你好这是del"));
      return;
    });

  command
    .subcommand('.sharp')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send([
        h.text("猜您在找，这个频道："),
        h("sharp", { id: session.guildId ?? session.channelId ?? '' })
      ]);
      return;
    });

  command
    .subcommand('.md [text:text]')
    .action(async ({ session }, text) => {

      if (!session) return;
      if (!text) {
        /*
[蓝字按钮](mqqapi://aio/inlinecmd?command=消息 md&enter=false&reply=false)
[点我私聊](https://ti.qq.com/new_open_qq/index.html?appid=64&url=mqqapi%3A%2F%2Fqqrobotaio%2Fopen%3Fuin%3D2854197108)

        */
        await session.send(h('markdown', {
          content: `
https://ti.qq.com/new_open_qq/index.html?appid=64&url=mqqapi%3A%2F%2Fqqrobotaio%2Fopen%3Fuin%3D2854197108
`,
          stream: true,
        }));
      } else {
        await session.send(h("markdown", text));
      }
      return;
    });

  command
    .subcommand('.ark24')
    .action(async ({ session }) => {

      if (!session) return;
      const msg = h('qq:ark24', {
        desc: '描述文本',
        prompt: '提示文本',
        title: '标题',
        metaDesc: '详情描述',
        img: 'https://forum.koishi.xyz/uploads/default/original/1X/72b32c99d52e391ce7dfc08d7fff86bd50ae1d03.png',
        link: 'mqqapi://openhalfscreenweb/?height=1920&url=https://forum.koishi.xyz/latest',
        subTitle: '来源',
      });
      await session.send(msg);
    });

  command
    .subcommand('.name')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(session.username);
      const rawData = session.event._data;
      const username = rawData?.d?.author?.username;
      ctx.logger.info(username);
      // ctx.logger.info(session.bot.ctx.root.config.autoAuthorize);
      return;
    });

  command
    .subcommand('.username')
    .action(async ({ session }) => {
      if (!session) return;
      const rawData = session.username;
      ctx.logger.info(rawData);
      await session.send(rawData);
      return;
    });

  command
    .subcommand('.按钮')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send([
        h.text("你好啊"),
        h("button", { id: 1, type: "action", text: "action按钮" }),
        h("button", { id: 2, type: "link", text: "link按钮", href: "bilibili.com" }),
        h("button", { id: 3, type: "input", text: "input按钮" }),
      ]);
      return;
    });

  command
    .subcommand('.quote')
    .action(async ({ session }) => {
      await session.send(h.quote(session.messageId ?? '') + "你好啊，我在回复你！你好啊，我在回复你！你好啊，我在回复你！");
      return;
    });


  command
    .subcommand('.session')
    .action(async ({ session }) => {
      ctx.logger.info(session);
      await session.send("已经打印！");
      return;
    });


  command
    .subcommand('.元素 [text:text]')
    .action(async ({ session }, text) => {

      if (!session) return;
      if (text) {
        ctx.logger.info("直接输入", h.parse(text));
        await session.send("已经打印！");
        return;
      }
      if (session.quote) {
        ctx.logger.info("引用输入", session.quote.elements);
        await session.send("已经打印！");
        return;
      }
      if (!text) {
        await session.send("请发送元素：");
        const aaa = await session.prompt(30 * 1000);
        ctx.logger.info("交互输入", h.parse(aaa));
        await session.send("已经打印！");
      }
      return;
    });

  // command
  //   .subcommand('.log [content:text]')
  //   .action(async ({ session }: { session: Session }, content) => {
  //     // 权限检查
  //     if (!content || !(
  //       session.userId.includes("7756242") ||
  //       session.userId.includes("1919892171") ||
  //       session.userId.includes("679a51f1d4893") ||
  //       session.platform.includes("sandbox")
  //     )) {
  //       return "不符合要求"
  //     }
  //     try {
  //       const contextNames = ['ctx', 'h', 'session', 'inspect'];
  //       const contextValues = [ctx, h, session, inspect];
  //       const dynamicFunction = new Function(...contextNames, `return ${content}`);
  //       const result = dynamicFunction(...contextValues);
  //       const loggerstr = inspect(result, { depth: null, colors: true })
  //       ctx.logger.info(loggerstr);
  //       await session.send("已经打印！")
  //       return;
  //     } catch (e) {
  //       ctx.logger.warn(`执行代码时出错: ${e.stack}`);
  //       return `执行代码时出错：${e.message}`;
  //     }
  //   });

  command
    .subcommand('.log')
    .action(async ({ session }) => {

      if (!session) return;
      ctx.logger.info("测试打印！！！");
      ctx.logger.info("++++++++++++++++++++");
      await session.send("已经打印！");
      return;
    });


  command
    .subcommand('.引用')
    .action(async ({ session }) => {

      if (!session) return;
      const messageId = session.messageId;
      if (!messageId) return;
      const quotemessage = String(h.quote(messageId)) + h.at(session.userId) + "你好啊，我在回复你！你好啊，我在回复你！你好啊，我在回复你！";
      ctx.logger.info(quotemessage);
      await session.send(quotemessage);
      const quotemessage2 = h("message", String(h.quote(messageId)) + h.at(session.userId) + "你好啊，我在回复你！你好啊，我在回复你！你好啊，我在回复你！");
      ctx.logger.info(`${quotemessage2}`);
      await session.send(quotemessage2);
      return;
    });
  command
    .subcommand('.剧透')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(h("spl", "你好啊"));
      return;
    });
  command
    .subcommand('.粗体')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(h("b", "这是粗体文本"));
      return;
    });
  command
    .subcommand('.斜体')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(h("i", "这是斜体文本"));
      return;
    });
  command
    .subcommand('.下划线')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(h("u", "这是下划线文本"));
      return;
    });
}
