import { Context, h, Logger, Session, Command } from 'koishi';

export function registerPlatform(ctx: Context, command: Command, logger: Logger) {
  ctx.platform("yunhu").on('guild-role-updated', async (session) => {
    ctx.logger.info(session);

  });

  command
    .subcommand('.selfrole')
    .action(async ({ session }) => {

      if (!session) return;
      const user = session.bot.user;
      if (user && 'role' in user) ctx.logger.info('%s', user.role);
      return;
    });


  command
    .subcommand('.下班提醒')
    .action(async ({ session }) => {

      if (!session) return;
      if (session.platform !== 'onebot') return;
      await session.send(h("at", { type: "all" }) + " 下班！打卡！日报！");
      return;
    });

  command
    .subcommand('.上班提醒')
    .action(async ({ session }) => {

      if (!session) return;
      if (session.platform !== 'onebot') return;
      await session.send(h("at", { type: "all" }) + " 上班！打卡！");
      return;
    });

  command
    .subcommand('.updatedrole')
    .action(async ({ session }) => {

      if (!session) return;
      await session.bot.updateGuildRole(`${session.guildId}`, 'koishi测试2', { name: 'SVIP' });
      return;
    });

  // ctx.platform("pbhh").on('guild-member-added', async (session) => {
  //   ctx.logger.info('added', session)
  // })

  const cmd = ctx.command('room', 'PBHH 聊天室测试');
  // 加入房间（建立持久 WS，开始接收消息）
  cmd.subcommand('.join <roomId:number>', '加入聊天室')
    .example('room.join 6')
    .action(async ({ session }, roomId) => {

      if (!session) return;
      if (!roomId) return '请输入房间 ID';
      const bot = session.bot.internal;
      bot.joinRoom(roomId);
      return `已发起加入房间 ${roomId}，等待 WS 连接建立…`;
    });
  // 离开房间（断开 WS）
  cmd.subcommand('.leave <roomId:number>', '离开聊天室')
    .example('room.leave 6')
    .action(async ({ session }, roomId) => {

      if (!session) return;
      if (!roomId) return '请输入房间 ID';
      const bot = session.bot.internal;
      bot.leaveRoom(roomId);
      return `已离开房间 ${roomId}`;
    });

  // // 切换房间（离开旧的，加入新的）
  // cmd.subcommand('.switch <fromId:number> <toId:number>', '切换聊天室')
  //   .example('room.switch 1 6')
  //   .action(async ({ session }: { session: Session }, fromId, toId) => {
  //     if (!toId) return '请输入要切换到的房间 ID'
  //     const bot = session.bot.internal
  //     if (fromId) {
  //       bot.leaveRoom(fromId)
  //     }
  //     bot.joinRoom(toId)
  //     return fromId
  //       ? `已从房间 ${fromId} 切换到房间 ${toId}`
  //       : `已加入房间 ${toId}`
  //   })

  // 列出所有房间
  cmd.subcommand('.list', '列出所有聊天室')
    .action(async ({ session }) => {

      if (!session) return;
      const list = await session.bot.getGuildList();
      const rooms = list.data.filter((g) => g.id.startsWith('room:'));
      if (!rooms.length) return '暂无聊天室';
      return rooms.map((r) => `[${r.id}] ${r.name}`).join('\n');
    });

  // 查看某个房间的历史消息（最近 10 条）
  cmd.subcommand('.history <roomId:number>', '查看聊天室历史消息')
    .example('room.history 6')
    .action(async ({ session }, roomId) => {

      if (!session) return;
      if (!roomId) return '请输入房间 ID';
      const list = await session.bot.getMessageList(`room:${roomId}`);
      if (!list.data.length) return '暂无历史消息';
      const lines = list.data.slice(-10).map((m) => {
        const who = m.user?.name ?? m.user?.id ?? '?';
        return `[${who}] ${m.content}`;
      });
      return lines.join('\n');
    });

  // 创建新聊天室
  cmd.subcommand('.create <name:text>', '创建聊天室')
    .example('room.create 新房间')
    .action(async ({ session }, name) => {

      if (!session) return;
      if (!name) return '请输入房间名称';
      const bot = session.bot.internal;
      const room = await bot.createRoom(name);
      return `已创建聊天室：ID=${room.id}  名称=${room.name}  创建者=${room.createdBy}`;
    });

  // 向指定房间发消息（无需加入）
  cmd.subcommand('.send <roomId:number> <content:text>', '向聊天室发送消息（无需加入）')
    .example('room.send 6 你好')
    .action(async ({ session }, roomId, content) => {

      if (!session) return;
      if (!roomId || !content) return '请输入房间 ID 和消息内容';
      const bot = session.bot.internal;
      await bot.sendRoomMessage(roomId, content);
      return `已向房间 ${roomId} 发送：${content}`;
    });

  // command
  //   .subcommand('.历史记录')
  //   .action(async ({ session }: { session: Session }, id) => {
  //     const aaa = await session.bot.internal.getFriendMsgHistory(session.userId)
  //     ctx.logger.info(aaa)
  //     return
  //   })

  ctx.command('test-timeout', '测试页面渲染超时')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send('开始测试，页面将在1分钟后渲染完成...');

      const page = await ctx.puppeteer.page();
      try {
        const html = `
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="UTF-8">
          <title>超时测试</title>
        </head>
        <body>
          <h1>正在加载...</h1>
          <div id="content"></div>
        </body>
        </html>
      `;

        await page.setContent(html);

        // 使用 waitForFunction 等待1分钟
        await page.waitForFunction(() => {
          return new Promise(resolve => {
            setTimeout(() => resolve(true), 60000);
          });
        });

        const screenshot = await page.screenshot();
        await session.send(h.image(screenshot, 'image/png'));
        return '✅ 测试完成';
      } catch (error) {
        // catch 里的错误默认是 unknown，需要先做类型收窄
        ctx.logger.info(error);
        const message = error instanceof Error ? error.message : String(error);
        return `❌ 测试失败: ${message}`;
      } finally {
        await page.close();
      }
    });



  // ctx.platform('qq').on('message', async (session) =>
  // {
  //   ctx.logger.info(session);
  //   ctx.logger.info(session.selfId);
  // });

  // ctx.platform('qq').on("before-send", async (session) =>
  // {
  //   ctx.logger.info(session);
  // });

  ctx.platform('qq').on("message", async (session) => {
    ctx.logger.info("quote内容： ", session.quote);
  });

  ctx.platform('qq').on('guild-member-request', async (session) => {
    if (!session.messageId) return;

    try {
      // 自动同意入群申请
      await session.bot.handleGuildMemberRequest(session.messageId, true);
      ctx.logger.info('已自动同意入群申请: %s', session.messageId);
    } catch (error) {
      ctx.logger.warn('自动同意入群申请失败: %o', error);
    }
  });

  // ctx.platform('onebot').on('guild-member-added', async (session) => {
  //   ctx.logger.info('[guild-member-added] %o', session);
  //   ctx.logger.info(session.guildId);
  //   ctx.logger.info(session.userId);
  //   ctx.logger.info(session.bot.muteGuildMember);
  //   await (session.bot).muteGuildMember((session.guildId),(session.userId),60000);
  // });




  ctx.platform('qq').on('guild-member-added', async (session) => {
    ctx.logger.info('[guild-member-added] %o', JSON.stringify(session));
    //  await session.send(h.text("欢迎新成员！"));
  });
  ctx.platform('qq').on("guild-added", async (session) => {
    ctx.logger.info('[guild-added] %o', JSON.stringify(session));
  });
  ctx.platform('bilibili').on("message", async (session) => {
    ctx.logger.info('[message] %o', JSON.stringify(session));
  });
  // ctx.platform('qq').on('guild-member-updated', async (session) => {
  //   ctx.logger.info('[guild-member-updated] %o', session);
  // });

  // ctx.platform('qq').on('guild-member-removed', async (session) => {
  //   ctx.logger.info('[guild-member-removed] %o', session);
  // });

  // ctx.on('message', async (session) => {
  //   ctx.logger.info(session.content)
  // })

  // ctx.on('iirose/broadcast', async (session, data) => {
  //   ctx.logger.info(session, data)
  // })

  // ctx.platform("iirose").on('guild-member-added', async (session) => {
  //   ctx.logger.info('added', session)
  // })

  // ctx.platform("iirose").on('guild-member-removed', async (session) => {
  //   ctx.logger.info('removed', session)
  // })

  // ctx.platform("iirose").on('guild-member-updated', async (session) => {
  //   ctx.logger.info('updated', session)
  // })

  // ctx.cache.set('foo', 'bar', 114514)


  // let testInterval: NodeJS.Timeout | null = null;
  // ctx.command('log-test', '压力测试日志输出')
  //   .action(async ({ session }: { session: Session }) => {
  //     if (testInterval) {
  //       clearInterval(testInterval);
  //       testInterval = null;
  //       return '日志压力测试已停止。';
  //     } else {
  //       let i = 0;
  //       testInterval = setInterval(() => {
  //         const loggers = ['test', 'database', 'adapter-onebot', 'http-server', 'plugin-a', 'plugin-b'];
  //         const loggerName = loggers[i % loggers.length];
  //         ctx.logger(loggerName).info(`压力测试日志 #${i++} - 这是一个为了测试长文本而生成的随机字符串: ${Math.random().toString(36).substring(7)}`);
  //       }, 10); // 每 10 毫秒输出一次以产生高压力
  //       return '日志压力测试已开始。再次运行命令以停止。';
  //     }
  //   });

  // command
  //   .subcommand('.@')
  //   .action(async ({ session }) =>
  //   {

  //     if (!session) return;
  //     await session.send("你好啊，你被艾特了！" + h.at(session.userId) + "你好啊，你被艾特了！");
  //     return;
  //   });
}
