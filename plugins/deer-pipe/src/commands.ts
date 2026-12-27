import { Context, h } from 'koishi';
import { createLedger } from './ledger';
import { createCalendar } from './calendar';
import { registerLeaderboard } from './leaderboard';

export async function registerCommands(ctx: Context, config: import('./index').PluginConfig, logger: Context['logger'], logInfo: (data: unknown) => void) {
  const { serial, stop, loadRecord, checkIn, save, getUserCurrency, lookupId, getCostTable } = createLedger(ctx, config, logger);
  let disposed = false;
  ctx.on('dispose', () => {
    disposed = true;
    stop();
  });
  const { getFontBase64, renderSignInCalendar } = await createCalendar(ctx, config, logInfo, logger);
  if (disposed) return;
  ctx.command('鹿管签到', '鹿管签到')
    .alias('deerpipe')
  ctx.command('鹿管签到/鹿管购买 [item]', '购买签到道具', { authority: 1 })
    .example("鹿管购买 锁")
    .example("鹿管购买 钥匙")
    .userFields(["id", "name", "permissions"])
    .action(async ({ session }, item) => {
      return serial([session.userId], async () => {
        const userId = session.userId;
        const costTable = getCostTable(session); // 获取合适的价格表
        const storeItems = costTable.store_item; // 从配置中获取商店商品列表

        const targetItem = storeItems.find(i => i.item === item);
        if (!targetItem) {
          const availableItems = storeItems.map(i => `${i.item}（${i.cost}点）`).join('\n');
          await session.execute(`鹿管购买 -h`);
          await session.send(`未找到商品：${item}，你可以购买以下商品：\n${availableItems}`);
          return;
        }
        const { cost } = targetItem;
        // 获取用户余额
        const balance = await getUserCurrency(session.user.id);
        if (balance + cost < 0) {
          await session.send(`余额不足，无法购买 ${item}，当前余额为 ${balance}。`);
          return;
        }
        try {
          const now = new Date();
          const month = now.getFullYear() + '-' + (now.getMonth() + 1);
          const userRecord = await loadRecord(userId, session.user.name || session.username, session.channelId, month);
          userRecord.itemInventory.push(item);
          await save([userRecord], [[session.user.id, cost]]);
        } catch (error) {
          logger.error(`用户 ${userId} 购买 ${item} 时出错: ${error}`);
          await session.send(`购买 ${item} 时出现问题，请稍后再试。`);
          return;
        }
        await session.send(`购买成功！已购买 ${item}，剩余点数为 ${balance + cost}。`);
      });
    });
  ctx.command('鹿管签到/戴锁', '允许/禁止别人帮你鹿', { authority: 1 })
    .alias('脱锁')
    .alias('带锁')
    .userFields(["id", "name", "permissions"])
    .action(async ({ session }) => {
      return serial([session.userId], async () => {
        const userId = session.userId;
        const now = new Date();
        const month = now.getFullYear() + '-' + (now.getMonth() + 1);
        const user = await loadRecord(userId, session.user.name || session.username, session.channelId, month, false);
        if (!user) {
          await session.send(session.text(`.notfound`));
          return;
        }
        if (!user.itemInventory || !user.itemInventory.includes('锁')) {
          await session.send(session.text('.no_item'));
          return;
        }
        const costTable = getCostTable(session); // 获取合适的价格表
        const cost = costTable.checkin_reward.find(c => c.command === '戴锁').cost;
        const balance = await getUserCurrency(session.user.id);
        if (balance + cost < 0) {
          await session.send(session.text(`.no_balance`, [balance]));
          return;
        }
        user.allowHelp = !user.allowHelp;
        const status = user.allowHelp ? '允许' : '禁止';
        const index = user.itemInventory.indexOf('锁');
        if (index !== -1) {
          user.itemInventory.splice(index, 1);
        }
        await save([user], [[session.user.id, cost]]);
        await session.send(session.text(`.successtip`, [status, balance + cost]));
      });
    });
  //看看日历
  ctx.command('鹿管签到/看鹿 [user]', '查看用户签到日历', { authority: 1 })
    .alias('看🦌')
    .alias('看看日历')
    .userFields(["id", "name", "permissions"])
    .example('看鹿 @用户')
    .action(async ({ session }, user) => {
      const currentDate = new Date();
      const currentYear = currentDate.getFullYear();
      const currentMonth = currentDate.getMonth() + 1;
      let targetUserId = session.userId;
      let targetUsername = session.user.name || session.username;
      if (user) {
        const parsedUser = h.parse(user)[0];
        if (parsedUser?.type === 'at') {
          const { id, name } = parsedUser.attrs;
          if (!id) {
            await session.send(session.text('.invalid_userid'));
            return;
          }
          targetUserId = id;
          targetUsername = name || (typeof session.bot.getUser === 'function' ? ((await session.bot.getUser(targetUserId))?.name || targetUserId) : targetUserId);
        } else {
          await session.send(session.text('.invalid_input_user'));
          return;
        }
      }
      const [targetRecord] = await ctx.database.get('deerpipe', { userid: targetUserId });
      if (!targetRecord) {
        await session.send(session.text('.notfound'));
        return;
      }
      // 获取用户余额
      const targetUserIduid = await lookupId(targetUserId, session)
      if (targetUserIduid === null) return
      const balance = await getUserCurrency(targetUserIduid); // 使用 targetUserId 对应的 aid 获取余额
      const imgBuf = await renderSignInCalendar(ctx, targetUserId, targetUsername, currentYear, currentMonth);
      const calendarImage = h.image(imgBuf, 'image/png');
      await sendWithDelete(session, h.at(targetUserId) + ` ` + h.text(session.text(`.balance`, [balance])));
      await sendWithDelete(session, calendarImage);
    });
  // 【鹿 [user]】指令，仅对 session.userId 进行签到
  ctx.command('鹿管签到/鹿 [user]', '鹿管签到', { authority: 1 })
    .alias('🦌')
    .userFields(["id", "name", "permissions"])
    .example('鹿')
    .action(async ({ session }, user) => {
      if (user) {
        // 如果检测到 user 参数，自动执行帮鹿指令
        await session.execute(`帮鹿 ${user}`);
        return;
      }
      return serial([session.userId], async () => {
        const currentDate = new Date();
        const currentYear = currentDate.getFullYear();
        const currentMonth = currentDate.getMonth() + 1;
        const currentDay = currentDate.getDate();
        const recordtime = `${currentYear}-${currentMonth}`;

        const costTable = getCostTable(session); // 获取合适的价格表
        const cost = costTable.checkin_reward.find(c => c.command === '鹿').cost;

        const sessionUserId = session.userId;
        const sessionUsername = session.user.name || session.username;
        const sessionRecord = await loadRecord(sessionUserId, sessionUsername, session.channelId, recordtime);
        if (!checkIn(sessionRecord, currentDay)) {
          const image = await renderSignInCalendar(ctx, sessionUserId, sessionUsername, currentYear, currentMonth);
          const tip = config.enable_blue_tip ? session.text('.enable_blue_tip') : '';
          await session.send(h.image(image, 'image/png') + '<p>' + session.text('.Already_signed_in') + tip);
          return;
        }
        await save([sessionRecord], [[session.user.id, cost]]);
        const imgBuf = await renderSignInCalendar(ctx, sessionUserId, sessionUsername, currentYear, currentMonth);
        const calendarImage = h.image(imgBuf, 'image/png');
        if (config.enable_blue_tip) {
          await sendWithDelete(session, calendarImage + `<p>` + h.at(sessionUserId) + session.text('.Sign_in_success', [sessionRecord.totaltimes, cost]) + session.text('.enable_blue_tip'));
        } else {
          await sendWithDelete(session, calendarImage + `<p>` + h.at(sessionUserId) + session.text('.Sign_in_success', [sessionRecord.totaltimes, cost]));
        }
        return;
      });
    });
  // 【帮鹿 [user]】指令，仅允许对输入的 user 进行签到
  ctx.command('鹿管签到/帮鹿 [user]', '帮助用户签到', { authority: 1 })
    .alias('帮🦌')
    .userFields(["id", "name", "permissions"])
    .example('帮鹿 @用户')
    .action(async ({ session }, user) => {
      if (!user || h.parse(user)[0]?.attrs.id === session.userId) {
        // 不带参数或提及自己时按普通签到处理
        await session.execute("鹿");
        return;
      }
      return serial([session.userId, h.parse(user)[0]?.attrs.id], async () => {
        const currentDate = new Date();
        const currentYear = currentDate.getFullYear();
        const currentMonth = currentDate.getMonth() + 1;
        const currentDay = currentDate.getDate();
        const recordtime = `${currentYear}-${currentMonth}`;

        const parsedUser = h.parse(user)[0];
        if (!parsedUser || parsedUser.type !== 'at' || !parsedUser.attrs.id) {
          await session.send(session.text('.invalid_input_user'));
          return;
        }
        const targetUserId = parsedUser.attrs.id;
        const targetUserIduid = await lookupId(targetUserId, session);
        if (targetUserIduid === null) return;
        let targetUsername = parsedUser.attrs.name ||
          (typeof session.bot.getUser === 'function' ?
            ((await session.bot.getUser(targetUserId))?.name || targetUserId) :
            targetUserId);

        const costTable1 = getCostTable(session, targetUserId); // 获取合适的价格表 // 被@的 // user
        const costTable2 = getCostTable(session); // 获取合适的价格表  //  session.userId
        const cost1 = costTable1.checkin_reward.find(c => c.command === '鹿').cost;
        const cost2 = costTable2.checkin_reward.find(c => c.command === '鹿@用户').cost;

        const targetRecord = await loadRecord(targetUserId, targetUsername, session.channelId, recordtime);
        const helperRecord = await loadRecord(session.userId, session.user.name || session.username, session.channelId, recordtime);
        if (!targetRecord.allowHelp) {
          const index = helperRecord.itemInventory.indexOf('钥匙');
          if (index < 0) {
            await session.send(session.text(".not_allowHelp"));
            return;
          }
          helperRecord.itemInventory.splice(index, 1);
        }
        const helpsignintimes: Record<string, number> = {};
        if (helperRecord.helpsignintimes) {
          const entries = helperRecord.helpsignintimes.split(',').map(entry => entry.split('='));
          for (const [date, count] of entries) {
            helpsignintimes[date] = parseInt(count) || 0;
          }
        }
        helpsignintimes[currentDay] = helpsignintimes[currentDay] || 0;
        // 检查帮助签到逻辑
        if (helpsignintimes[currentDay] >= config.maximum_helpsignin_times_per_day) {
          await session.send(`你今天已经帮助别人签到 ${config.maximum_helpsignin_times_per_day} 次，抵达上限，无法继续帮助~`);
          return;
        }
        if (!checkIn(targetRecord, currentDay)) {
          const image = await renderSignInCalendar(ctx, targetUserId, targetUsername, currentYear, currentMonth);
          const tip = config.enable_blue_tip ? session.text('.enable_blue_tip') : '';
          await session.send(h.image(image, 'image/png') + '<p>' + session.text('.Already_signed_in') + tip);
          return;
        }
        helpsignintimes[currentDay] += 1;
        helperRecord.helpsignintimes = Object.entries(helpsignintimes).map(([date, count]) => date + '=' + count).join(',');
        await save([targetRecord, helperRecord], [[targetUserIduid, cost1], [session.user.id, cost2]]);
        if (!targetRecord.allowHelp) await session.send(session.text(".use_key_to_help", [targetUserId]));
        // 渲染图片
        const imgBuf = await renderSignInCalendar(ctx, targetUserId, targetUsername, currentYear, currentMonth);
        const calendarImage = h.image(imgBuf, 'image/png');
        // 发送带图片的消息
        const message = `${calendarImage}\n` + `${session.text('.Sign_in_success', [targetRecord.totaltimes, cost1])} `;
        await sendWithDelete(session, `${h.at(session.userId)} ${session.text('.Help_sign_in', [targetUsername, cost2])}`);
        if (config.enable_blue_tip) {
          await sendWithDelete(session, message + session.text('.enable_blue_tip'));
        } else {
          await sendWithDelete(session, message);
        }
      });
    });
  registerLeaderboard(ctx, config, getFontBase64, logInfo);
  ctx.command('鹿管签到/补鹿 [day] [user]', '补签某日', { authority: 1 })
    .alias('补🦌')
    .userFields(["id", "name", "permissions"])
    .example('补鹿 1')
    .example('补鹿 1 @用户')
    .action(async ({ session }, day: string, user) => {
      return serial([session.userId, user && h.parse(user)[0]?.attrs.id], async () => {
        const dayNum = parseInt(day, 10);
        const currentDate = new Date();
        const currentYear = currentDate.getFullYear();
        const currentMonth = currentDate.getMonth() + 1;
        const currentDay = currentDate.getDate();
        let targetUserId = session.userId;
        let targetUsername = session.user.name || session.username;
        const costTable = getCostTable(session); // 获取合适的价格表
        // 默认消耗货币为补签自己
        let cost = costTable.checkin_reward.find(c => c.command === '补鹿').cost;
        // 处理用户输入
        if (user) {
          const parsedUser = h.parse(user)[0];
          if (parsedUser?.type === 'at') {
            const { id, name } = parsedUser.attrs;
            if (!id) {
              await session.send(session.text('.invalid_userid'));
              return;
            }
            // 如果是为他人补签，调整目标用户和消耗
            targetUserId = id;
            // targetUsername = name || id; // 使用名字或ID
            targetUsername = name || (typeof session.bot.getUser === 'function' ? ((await session.bot.getUser(targetUserId))?.name || targetUserId) : targetUserId);
            cost = costTable.checkin_reward.find(c => c.command === '补鹿@用户').cost;
          } else {
            await session.send(session.text('.invalid_input_user'));
            return;
          }
        }
        // 校验输入日期
        if (isNaN(dayNum) || dayNum < 1 || dayNum > 31 || dayNum > currentDay) {
          await session.send(session.text('.invalid_day'));
          return;
        }
        // 获取用户记录
        const record = await loadRecord(targetUserId, targetUsername, session.channelId, currentYear + '-' + currentMonth, false);
        if (!record) {
          await session.send(session.text('.No_record'));
          return;
        }
        // 检查目标用户余额
        const targetUserIduid = session.user.id;
        const balance = await getUserCurrency(targetUserIduid);
        if (balance < Math.abs(cost)) { // 使用绝对值进行检查
          await session.send(session.text('.Insufficient_balance'));
          return;
        }
        if (!checkIn(record, dayNum)) {
          const message = config.enable_deerpipe
            ? session.text('.maximum_times_per_day', [dayNum, config.maximum_times_per_day])
            : h.at(targetUserId) + ' ' + session.text('.Already_resigned', [dayNum]);
          await session.send(message);
          return;
        }
        // 扣除货币
        await save([record], [[targetUserIduid, -Math.abs(cost)]]);
        // 渲染签到日历
        const imgBuf = await renderSignInCalendar(ctx, targetUserId, targetUsername, currentYear, currentMonth);
        const calendarImage = h.image(imgBuf, 'image/png');
        // 发送签到成功信息
        if (user) {
          await sendWithDelete(session, calendarImage + `<p>` + h.at(targetUserId) + session.text('.help_others_Resign_success', [dayNum]) + `<p>` + h.at(session.userId) + session.text('.help_others_Resign_success_cost', [cost]));
        } else {
          await sendWithDelete(session, calendarImage + `<p>` + h.at(targetUserId) + session.text('.Resign_success', [dayNum, cost]));
        }
        return;
      });
    });
  ctx.command('鹿管签到/戒鹿 [day]', '取消某日签到', { authority: 1 })
    .alias('戒🦌')
    .alias('寸止')
    .userFields(["id", "name", "permissions"])
    .example('戒鹿 1')
    .action(async ({ session }, day?: string) => {
      return serial([session.userId], async () => {
        const currentDate = new Date();
        const currentYear = currentDate.getFullYear();
        const currentMonth = currentDate.getMonth() + 1;
        const currentDay = currentDate.getDate();
        const recordtime = `${currentYear}-${currentMonth}`;
        const dayNum = day ? parseInt(day, 10) : currentDay;
        if (isNaN(dayNum) || dayNum < 1 || dayNum > 31 || dayNum > currentDay) {
          await session.send(session.text('.invalid_day'));
          return;
        }
        const record = await loadRecord(session.userId, session.user.name || session.username, session.channelId, recordtime, false);
        if (record) {
          const costTable = getCostTable(session); // 获取合适的价格表
          // 从配置中获取取消签到的奖励或费用
          const cost = costTable.checkin_reward.find(c => c.command === '戒鹿').cost;
          // 检查用户是否有足够的货币
          const userCurrency = await getUserCurrency(session.user.id);
          if (userCurrency + cost < 0) {
            await session.send(`${h.at(session.userId)} ${session.text('.insufficient_currency')}`);
            return;
          }
          // 更新用户名
          const username = session.user.name || session.username;
          if (record.username !== username) {
            record.username = username;
          }
          // 查找并更新签到记录
          const dayRecordIndex = record.checkindate.findIndex(date => Number(date.split('=')[0]) === dayNum);
          if (dayRecordIndex !== -1) {
            const [dayStr, count] = record.checkindate[dayRecordIndex].split('=');
            let newCount = (parseInt(count) || 0) - 1;
            if (newCount > 0) {
              record.checkindate[dayRecordIndex] = `${dayStr}=${newCount}`;
            } else {
              record.checkindate.splice(dayRecordIndex, 1);
            }
            record.totaltimes = Math.max(0, record.totaltimes - 1);
            // 更新用户货币
            await save([record], [[session.user.id, cost]]);
            const imgBuf = await renderSignInCalendar(ctx, session.userId, username, currentYear, currentMonth);
            const calendarImage = h.image(imgBuf, 'image/png');
            await sendWithDelete(session, calendarImage + `<p>` + h.at(session.userId) + session.text('.Cancel_sign_in_success', [dayNum, cost]));
          } else {
            await session.send(`${h.at(session.userId)} ${session.text('.No_sign_in', [dayNum])}`);
          }
        } else {
          await session.send(`${h.at(session.userId)} ${session.text('.No_sign_in', [dayNum])}`);
        }
      });
    });
  async function sendWithDelete(session: import('koishi').Session, content: h.Fragment) {
    if (disposed) return;
    if (!config.delete_message_after_signin) {
      // 如果未开启撤回功能，直接发送消息
      await session.send(content);
      return
    }
    const messageResult = await session.send(content);
    if (disposed) return;
    // 设置定时器在指定时间后撤回消息
    ctx.setTimeout(async () => {
      try {
        if (Array.isArray(messageResult)) {
          // 如果返回的是消息ID数组，撤回所有消息
          for (const messageId of messageResult) {
            await session.bot.deleteMessage(session.channelId, messageId);
          }
        } else if (typeof messageResult === 'number' || typeof messageResult === 'string') {
          // 如果返回的是单个消息ID，撤回该消息
          await session.bot.deleteMessage(session.channelId, messageResult);
        }
        logInfo(`已撤回签到消息，消息ID: ${messageResult}`);
      } catch (error) {
        logger.error(`撤回消息失败: ${error}`);
      }
    }, config.delete_message_time * 1000);

    return messageResult;
  }
}
