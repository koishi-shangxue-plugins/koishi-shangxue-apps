import { Context, h } from 'koishi'
import type { Config, Logs } from './index'
import type { Markdown } from './markdown'
import type { Logins } from './state'
import { fetchData } from './request'

interface Messages {
    code: number
    message?: string
    error?: string
    data?: { privateMsgs: { title: string, send_time: string, content: string }[] }
}

interface Statistics {
    retcode: number
    msg?: string
    data?: { msg_data: (Record<string, string | number> & { next_day_retention?: string | number })[] }
}

export function registerQueries(ctx: Context, config: Config, logins: Logins, markdown: Markdown, { info: logInfo, error: logError }: Logs) {
    ctx.command(`${config.commandName}.${config.messagecommandName} [innumber:number]`)
        .action(async ({ session }, innumber) => {
            if (config.onlysessiondirect && !session.isDirect) {
                return '请在私聊中使用此指令';
            }
            const userId = session.userId;
            const entry = logins.get(session)
            const userLoginInfo = entry?.account
            const signal = entry?.controller.signal

            if (!userLoginInfo || !userLoginInfo.uin) { // 检查 uin 确保登录成功
                if (!config.rawmarkdown) {
                    return session.text(`commands.${config.messagecommandName}.messages.noLogin`);
                } else {
                    await markdown.menu(session)
                    return
                }
            }

            const messageUrl = "https://q.qq.com/pb/AppFetchPrivateMsg";
            const headers = {
                'Content-Type': 'application/json',
                'Cookie': `quin=${userLoginInfo.uin}; quid=${userLoginInfo.quid}; qticket=${userLoginInfo.ticket}; developerId=${userLoginInfo.quid}`
            };
            const postData = {
                "page_num": 0,
                "page_size": 9999,
                "receiver": userLoginInfo.quid,
                "appType": 2
            };

            try {
                logInfo(`[${userId}] 开始获取站内信`);
                const messageResponse = await fetchData<Messages>(ctx, signal, messageUrl, headers, postData)
                if (signal.aborted) return
                if (messageResponse.code === 0 && messageResponse.data && messageResponse.data.privateMsgs) {
                    const messages = messageResponse.data.privateMsgs;
                    if (messages.length > 0) {
                        const number = innumber || config.QQmessagenumber || 3; // 使用配置的默认值
                        const count = Math.min(number, messages.length);

                        let textContent = ''; // 存储累加的文本内容
                        let figureContent = h('figure'); // 存储合并转发的内容
                        const attrs = {
                            userId: session.userId,
                            nickname: session.author?.nickname || session.username,
                        };

                        for (let i = 0; i < count; i++) {
                            const msg = messages[i];
                            let contentText = session.text(`commands.${config.messagecommandName}.messages.messageItem`, [msg.title, new Date(parseInt(msg.send_time) * 1000).toLocaleString(), msg.content]);
                            if (config.QQQ) {
                                // 移除所有 URL
                                const urlRegex = /(https?:\/\/[^\s]+)/g; // 匹配 http 或 https 开头的 URL
                                contentText = contentText.replace(urlRegex, '');
                            }
                            if (config.isfigureQQmessage && session.platform === "onebot") {
                                figureContent.children.push(h('message', attrs, contentText));
                            } else {
                                textContent += contentText + '\n\n\n'; // 累加文本，添加换行符分隔
                            }
                        }

                        if (config.isfigureQQmessage && session.platform === "onebot") {
                            logInfo(`[${userId}] 使用合并转发发送站内信`);
                            await session.send(figureContent);
                        } else {
                            logInfo(`[${userId}] 使用累加拼接发送站内信`);
                            if (!config.rawmarkdown) {
                                await session.send(textContent.trim()); // 发送累加文本消息，去除尾部可能的换行符
                            } else {
                                await markdown.result(session, textContent)
                            }
                        }


                        logInfo(`[${userId}] 成功获取站内信，共 ${messages.length} 条，显示 ${count} 条`);
                    } else {
                        await session.send(session.text(`commands.${config.messagecommandName}.messages.noMessages`));
                        logInfo(`[${userId}] 暂无站内信`);
                    }
                } else {
                    await session.send(session.text(`commands.${config.messagecommandName}.messages.fetchMessageError`, [messageResponse.error || messageResponse.message || "未知错误"]));
                    logError('站内信 API 请求失败')
                }
            } catch {
                if (signal.aborted) return
                logError('获取站内信时发生异常')
                return session.text(`commands.${config.messagecommandName}.messages.fetchMessageError`, ['请求失败，请稍后重试'])
            }
        })

    ctx.command(`${config.commandName}.${config.botdatacommandName} [days:number]`)
        .action(async ({ session }, days) => {
            const userId = session.userId;
            const entry = logins.get(session)
            const userLoginInfo = entry?.account
            const signal = entry?.controller.signal

            if (!userLoginInfo || !userLoginInfo.uin) { // 检查 uin 确保登录成功
                return session.text(`commands.${config.botdatacommandName}.messages.noLogin`);
            }

            // 确定显示天数，优先级：指令参数 > 配置 > 默认值7天
            let displayDays = Math.floor(days || config.botdatanumber || 7);
            if (displayDays <= 0) displayDays = 1; // 至少查1天，防止错误
            if (displayDays > 30) displayDays = 30; // 限制最大显示天数

            const data_range = 2; // 强制请求30天数据
            const botDataUrl = `https://bot.q.qq.com/cgi-bin/datareport/read?bot_appid=${userLoginInfo.appid}&data_type=1&data_range=${data_range}&scene_id=1`;

            const headers = {
                'Content-Type': 'application/json',
                'Cookie': `quin=${userLoginInfo.uin}; quid=${userLoginInfo.quid}; qticket=${userLoginInfo.ticket}; developerId=${userLoginInfo.quid}`
            };

            try {
                logInfo(`[${userId}] 开始获取机器人数据，请求30天数据，显示天数: ${displayDays}`); // 使用 displayDays
                const dataResponse = await fetchData<Statistics>(ctx, signal, botDataUrl, headers)
                if (signal.aborted) return
                if (dataResponse.retcode === 0 && dataResponse.data && dataResponse.data.msg_data) {
                    const msgData = dataResponse.data.msg_data; // 获取30天数据
                    if (msgData.length === 0) {
                        return session.text(`commands.${config.botdatacommandName}.messages.noData`);
                    }

                    let textContent = ''; // 存储累加的文本内容
                    let figureContent = h('figure'); // 存储合并转发的内容
                    const attrs = {
                        userId: session.userId,
                        nickname: session.author?.nickname || session.username,
                    };

                    // 计算平均数据
                    const actualDisplayDays = Math.min(displayDays, msgData.length);
                    const dataToCalculate = msgData.slice(0, actualDisplayDays);

                    let totalUpMsgCnt = 0;
                    let totalUpMsgUv = 0;
                    let totalDownMsgCnt = 0;
                    let totalDownPassiveMsgCnt = 0;
                    let totalDownInitiativeMsgCnt = 0;
                    let totalInlineMsgCnt = 0;
                    let totalBotMsgCnt = 0;
                    let totalRetention = 0;
                    let retentionCount = 0;

                    dataToCalculate.forEach(botData => {
                        totalUpMsgCnt += parseInt(String(botData['up_msg_cnt']), 10) || 0;
                        totalUpMsgUv += parseInt(String(botData['up_msg_uv']), 10) || 0;
                        totalDownMsgCnt += parseInt(String(botData['down_msg_cnt']), 10) || 0;
                        totalDownPassiveMsgCnt += parseInt(String(botData['down_passive_msg_cnt']), 10) || 0;
                        totalDownInitiativeMsgCnt += parseInt(String(botData['down_initiative_msg_cnt']), 10) || 0;
                        totalInlineMsgCnt += parseInt(String(botData['inline_msg_cnt']), 10) || 0;
                        totalBotMsgCnt += parseInt(String(botData['bot_msg_cnt']), 10) || 0;

                        if (botData['next_day_retention'] !== undefined && botData['next_day_retention'] !== 0 && botData['next_day_retention'] !== '-') {
                            totalRetention += Number.parseFloat(String(botData['next_day_retention'])) || 0;
                            retentionCount++;
                        }
                    });

                    const avgUpMsgCnt = Math.round(totalUpMsgCnt / actualDisplayDays);
                    const avgUpMsgUv = Math.round(totalUpMsgUv / actualDisplayDays);
                    const avgDownMsgCnt = Math.round(totalDownMsgCnt / actualDisplayDays);
                    const avgDownPassiveMsgCnt = Math.round(totalDownPassiveMsgCnt / actualDisplayDays);
                    const avgDownInitiativeMsgCnt = Math.round(totalDownInitiativeMsgCnt / actualDisplayDays);
                    const avgInlineMsgCnt = Math.round(totalInlineMsgCnt / actualDisplayDays);
                    const avgBotMsgCnt = Math.round(totalBotMsgCnt / actualDisplayDays);
                    const avgRetention = retentionCount > 0 ? (totalRetention / retentionCount).toFixed(8) : '-';

                    const firstDate = dataToCalculate[actualDisplayDays - 1]['report_date'];
                    const lastDate = dataToCalculate[0]['report_date'];
                    const sceneName = dataToCalculate[0]['scene_name'] || '全部';

                    // 生成平均数据内容
                    const avgData = [
                        `报告日期: ${firstDate} - ${lastDate}`,
                        `平均上行消息量: ${avgUpMsgCnt}`,
                        `平均上行消息人数: ${avgUpMsgUv}`,
                        `平均下行消息量: ${avgDownMsgCnt}`,
                        `平均被动消息数: ${avgDownPassiveMsgCnt}`,
                        `平均主动消息数: ${avgDownInitiativeMsgCnt}`,
                        `平均内联消息数: ${avgInlineMsgCnt}`,
                        `平均总消息量: ${avgBotMsgCnt}`,
                        `平均对话用户次日留存: ${avgRetention}`,
                        `场景名称: ${sceneName}`,
                    ].join('\n');
                    const avgContent = session.text(`commands.${config.botdatacommandName}.messages.dataDisplay`, ['以下平均数据', avgData]);

                    // 先添加平均数据
                    if (config.isfigurebotdata && session.platform === "onebot") {
                        figureContent.children.push(h('message', attrs, avgContent));
                    } else {
                        textContent += avgContent + '\n\n\n';
                    }

                    // 然后添加每日数据
                    for (let i = 0; i < actualDisplayDays; i++) {
                        const botData = msgData[i];
                        const dailyData = [
                            `报告日期: ${botData['report_date']}`,
                            `上行消息量: ${botData['up_msg_cnt']}`,
                            `上行消息人数: ${botData['up_msg_uv']}`,
                            `下行消息量: ${botData['down_msg_cnt']}`,
                            `被动消息数: ${botData['down_passive_msg_cnt']}`,
                            `主动消息数: ${botData['down_initiative_msg_cnt']}`,
                            `内联消息数: ${botData['inline_msg_cnt']}`,
                            `总消息量: ${botData['bot_msg_cnt']}`,
                            `对话用户次日留存: ${botData['next_day_retention'] !== undefined && botData['next_day_retention'] !== 0 ? botData['next_day_retention'] : '-'}`,
                            `场景名称: ${botData['scene_name']}`,
                        ].join('\n');
                        const content = session.text(`commands.${config.botdatacommandName}.messages.dataDisplay`, [`${botData['report_date']}`, dailyData]);

                        if (config.isfigurebotdata && session.platform === "onebot") {
                            figureContent.children.push(h('message', attrs, content))
                        } else {
                            textContent += content + '\n\n\n'; // 累加文本，添加换行符分隔
                        }
                    }

                    if (config.isfigurebotdata && session.platform === "onebot") {
                        logInfo(`[${userId}] 使用合并转发发送机器人数据`);
                        await session.send(figureContent); // 一次性发送合并转发消息
                    } else {
                        logInfo(`[${userId}] 发送累加文本机器人数据`);
                        if (!config.rawmarkdown) {
                            await session.send(textContent.trim()); // 一次性发送累加文本消息，去除尾部可能的换行符
                        } else {
                            await markdown.result(session, textContent)
                        }

                    }


                    logInfo(`[${userId}] 成功获取机器人数据，共30天数据，显示 ${displayDays} 天`);

                } else {
                    await session.send(session.text(`commands.${config.botdatacommandName}.messages.fetchDataError`, [dataResponse.msg || "未知错误"]));
                    logError('机器人数据 API 请求失败')
                }
            } catch {
                if (signal.aborted) return
                logError('获取机器人数据时发生异常')
                return session.text(`commands.${config.botdatacommandName}.messages.fetchDataError`, ['请求失败，请稍后重试'])
            }
        })
}
