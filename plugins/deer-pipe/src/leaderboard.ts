import { Context, h } from 'koishi';

export function registerLeaderboard(ctx: Context, config: import('./index').PluginConfig, getFontBase64: () => string, logInfo: (data: unknown) => void) {
  ctx.command('鹿管签到/鹿榜', '查看签到排行榜', { authority: 1 })
    .alias('🦌榜')
    .action(async ({ session }) => {
      const enableAllChannel = config.enable_allchannel;
      // 获取所有记录，如果不启用跨群组，则过滤 channelId
      const records = await ctx.database.get('deerpipe', {});
      const filteredRecords = enableAllChannel
        ? records
        : records.filter(record => record.channelId?.includes(session.channelId));
      logInfo(filteredRecords)
      const now = new Date();
      const currentMonth = now.getMonth() + 1;
      const currentYear = now.getFullYear();
      const currentRecordtime = `${currentYear}-${currentMonth}`;
      // 筛选出当月有签到记录的用户
      let validRecords = filteredRecords.filter(record => {
        return (config.Reset_Cycle !== '每月' || record.recordtime === currentRecordtime) && record.totaltimes > 0;
      });
      // 按签到次数排序
      validRecords.sort((a, b) => b.totaltimes - a.totaltimes);
      const topRecords = validRecords.slice(0, config.leaderboard_people_number);
      // 构造排行榜数据
      const rankData = topRecords.map((record, index) => ({
        order: index + 1,
        card: h.escape(record.username || record.userid),
        sum: record.totaltimes,
      }));
      // 在实际渲染时获取字体
      const fontBase64 = getFontBase64();
      const leaderboardHTML = `
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>鹿管排行榜</title>
<style>
@font-face {
font-family: 'MiSans';
src: url(data:font/truetype;charset=utf-8;base64,${fontBase64}) format('truetype');
}
* {
font-family: 'MiSans', sans-serif;
}
body {
font-family: 'Microsoft YaHei', Arial, sans-serif;
background-color: #f0f4f8;
margin: 0;
padding: 20px;
display: flex;
justify-content: center;
align-items: flex-start;
}
.container {
background-color: white;
border-radius: 10px;
box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);
padding: 30px;
width: 100%;
max-width: 500px;
}
h1 {
text-align: center;
color: #2c3e50;
margin-bottom: 30px;
font-size: 28px;
}
.ranking-list {
list-style-type: none;
padding: 0;
margin: 0;
}
.ranking-item {
display: flex;
align-items: center;
padding: 15px 10px;
border-bottom: 1px solid #ecf0f1;
transition: background-color 0.3s;
}
.ranking-item:hover {
background-color: #f8f9fa;
}
.ranking-number {
font-size: 18px;
font-weight: bold;
margin-right: 15px;
min-width: 30px;
color: #7f8c8d;
}
.medal {
font-size: 24px;
margin-right: 15px;
}
.name {
flex-grow: 1;
font-size: 18px;
}
.channels {
font-size: 14px;
color: #7f8c8d;
margin-left: 10px;
}
.count {
font-weight: bold;
color: #e74c3c;
font-size: 18px;
}
.count::after {
content: ' 次';
font-size: 14px;
color: #95a5a6;
}
</style>
</head>
<body>
<div class="container">
<h1>🦌 ${currentMonth}月鹿管排行榜 🦌</h1>
<ol class="ranking-list">
${rankData.map(deer => `
<li class="ranking-item">
<span class="ranking-number">${deer.order}</span>
${deer.order === 1 ? '<span class="medal">🥇</span>' : ''}
${deer.order === 2 ? '<span class="medal">🥈</span>' : ''}
${deer.order === 3 ? '<span class="medal">🥉</span>' : ''}
<span class="name">${deer.card}</span>
<span class="count">${deer.sum}</span>
</li>
`).join('')}
</ol>
</div>
</body>
</html>
`;
      const page = await ctx.puppeteer.page();
      let leaderboardImage: h;
      try {
        await page.setContent(leaderboardHTML, { waitUntil: 'domcontentloaded' });
        // 等待容器元素加载完成
        await page.waitForSelector('.container', { timeout: 5000 });
        const leaderboardElement = await page.$('.container');
        const boundingBox = await leaderboardElement.boundingBox();
        await page.setViewport({
          width: Math.ceil(boundingBox.width),
          height: Math.ceil(boundingBox.height),
        });
        const imgBuf = await leaderboardElement.screenshot({ captureBeyondViewport: false });
        leaderboardImage = h.image(imgBuf, 'image/png');
      } finally {
        await page.close();
      }
      await session.send(leaderboardImage);
    });
}
