import { Context, h, Logger, sleep, Session, Command } from 'koishi';

export function registerInteraction(ctx: Context, command: Command, logger: Logger) {
  ctx.command('这是一个超级长的测试指令这是一个超级长的测试指令这是一个超级长的测试指令这是一个超级长的测试指令', "这是一个超级长的测试指令这是一个超级长的测试指令这是一个超级长的测试指令这一个超级长的测试指令")
    .action(async ({ session }) => {

      if (!session) return;
      ctx.assets.transform("");
      ctx.logger.info("===");
      return;
    });
  command
    .subcommand('.按钮2')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(h("qq:button", {
        "render_data": {
          "label": "再来一次",
          "style": 2
        },
        "action": {
          "type": 2,
          "permission": {
            "type": 2
          },
          "data": "消息 按钮2",
          "enter": true
        }
      }));
      return;
    });

  command
    .subcommand('.canvas')
    .action(async ({ session }) => {

      if (!session) return;
      const aaa = await ctx.canvas.loadImage("file://D:/Pictures/koishi/moving_square_loop.webp");
      ctx.logger.info(aaa);
      await session.send("已经打印");
      return;
    });

  command
    .subcommand('.按钮')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send([
        h("markdown", "# 你好"),
        h("button", {
          text: "消息 按钮"
        })]);
      return;
    });

  async function sendMenuMessage(session: Session, message: unknown): Promise<void> {
    type QQSender = {
      sendMessage(id: string, body: unknown): Promise<unknown>
      sendPrivateMessage(id: string, body: unknown): Promise<unknown>
    }
    const sess = session as Session & { qq?: QQSender, qqguild?: QQSender };
    const guildId = sess.event.guild?.id;
    const userId = sess.event.user?.id;

    if (guildId) {
      if (sess.qq) {
        await sess.qq.sendMessage(sess.channelId, message);
        return;
      }

      if (sess.qqguild) {
        await sess.qqguild.sendMessage(sess.channelId, message);
        return;
      }
    }

    if (userId && sess.qq) {
      await sess.qq.sendPrivateMessage(userId, message);
      return;
    }

    throw new Error('当前会话没有可用的发送目标。');
  }
  ctx.on('interaction/button', async (session: Session) => {
    ctx.logger.info(`接收到回调按钮内容： `, session);
  });

  command
    .subcommand('.QQ回调按钮')
    .action(async ({ session }) => {
      if (!session) return 'no session';
      if (session.platform !== 'qq') return 'only qq';

      const message = {
        msg_type: 2,
        msg_id: session.messageId || '', // 普通markdown消息用这个消息id，响应回调按钮的markdown消息用event_id
        // event_id: 'INTERACTION_CREATE',
        // event_id是只有响应回调按钮的markdown消息才能加上，普通markdown消息不能加这个参数
        markdown: {
          content: '## 按钮测试\n### 这是一个 QQ 回调按钮测试',
        },
        keyboard: {
          content: {
            rows: [
              {
                buttons: [
                  {
                    render_data: {
                      label: '再来一次',
                      style: 2,
                    },
                    action: {
                      type: 1,
                      permission: { type: 2 },
                      data: '/jrysprpr',
                      enter: true,
                    },
                  },
                ],
              },
            ],
          },
        },
      };

      await sendMenuMessage(session, message);
      return;
    });

  command
    .subcommand('.fork')
    .action(async ({ session }, id) => {

      if (!session) return;
      // 手动创建一个新对象，复制 session 的主要属性
      // 这样可以避免复制不可克隆的属性（如 Proxy、函数等）
      let forksession = {
        ...session,
        content: session.content,  // 显式复制 content 字符串
      };

      ctx.logger.info("修改前 forksession.content:", forksession.content);
      ctx.logger.info("修改前 session.content:", session.content);

      forksession.content = "123123";

      ctx.logger.info("修改后 forksession.content:", forksession.content);
      ctx.logger.info("修改后 session.content:", session.content);
      return;
    });

  command
    .subcommand('.rea')
    .action(async ({ session }) => {

      if (!session) return;
      // channelId 也可能为空，这里单独收窄
      const channelId = session.channelId;
      if (!channelId) return;
      const parts = channelId.split(':');
      const [repoPrefix, type, numberStr] = parts;
      const [owner, repo] = repoPrefix.split('/');
      const issueNumber = parseInt(numberStr);

      let reactionId: number;

      // 判断是评论还是 Issue/PR 本身
      if (session.messageId !== 'issue' && session.messageId !== 'pull' && session.messageId !== 'discussion') {
        // 评论消息的 messageId 需要先确认存在
        const messageId = session.messageId;
        if (!messageId) return;
        const commentId = parseInt(messageId);

        // 创建反应
        reactionId = await session.bot.internal.createIssueCommentReaction(
          owner, repo, commentId, '+1'
        );

        await session.send(`已添加反应 👍，反应 ID: ${reactionId}，5秒后自动删除...`);

        // 等待 5 秒
        await sleep(5000);

        // 删除反应
        await session.bot.internal.deleteIssueCommentReaction(
          owner, repo, commentId, reactionId
        );

        return `已删除反应 ID: ${reactionId}`;
      } else {
        // 这是 Issue/PR 本身
        reactionId = await session.bot.internal.createIssueReaction(
          owner, repo, issueNumber, '+1'
        );

        await session.send(`已添加反应 👍，反应 ID: ${reactionId}，5秒后自动删除...`);

        // 等待 5 秒
        await sleep(5000);

        // 删除反应
        await session.bot.internal.deleteIssueReaction(
          owner, repo, issueNumber, reactionId
        );

        return `已删除反应 ID: ${reactionId}`;
      }
    });


  command
    .subcommand('logger')
    .action(async ({ session }, id) => {

      if (!session) return;
      logger.info("123123");
      ctx.logger.info("123123");
      return;
    });

  ctx.command('trans')
    .action(async ({ session }) => {

      if (!session) return;
      ctx.assets.transform("");
      ctx.logger.info("===");
      return;
    });

  ctx.command('aauth')
    .userFields(["authority"])
    .action(async ({ session }: { session?: Session<'authority'>; }) => {
      // 这里的 session 需要显式声明 authority 字段，并处理可空类型
      if (!session) return;
      const user = session.user;
      if (!user) return;
      const auth = user.authority;
      ctx.logger.info(auth);
      await session.send(h.text(auth.toString()));
      return;
    });
}
