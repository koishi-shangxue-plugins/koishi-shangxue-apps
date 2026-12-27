import { Context, h } from 'koishi';
import fs from 'node:fs';
import path from 'node:path';

export async function createCalendar(ctx: Context, config: import('./index').PluginConfig, logInfo: (message: string) => void, logger: Context['logger']) {
  async function readFileAsBase64(filePath: string): Promise<string> {
    const data = await fs.promises.readFile(filePath);
    return data.toString('base64');
  }
  // 根据预设值选择对应的图片路径
  const presetPaths: Record<string, string> = {
    '1': path.join(__dirname, '../png/1/1.png'),
    '2': path.join(__dirname, '../png/2/1.png'),
  };
  const presetPaths2: Record<string, string> = {
    '1': path.join(__dirname, '../png/1/2.png'),
    '2': path.join(__dirname, '../png/2/2.png'),
  };
  const calendarImagePath1 = config.calendarImagePreset1 === '0' ? config.calendarImagePath1 : presetPaths[config.calendarImagePreset1];
  const calendarImagePath2 = config.calendarImagePreset2 === '0' ? config.calendarImagePath2 : presetPaths2[config.calendarImagePreset2];
  const calendarpngimagebase64_1 = await readFileAsBase64(calendarImagePath1);
  const calendarpngimagebase64_2 = await readFileAsBase64(calendarImagePath2);

  // 获取字体 Data URL 的函数（延迟到实际使用时调用）
  function getFontBase64(): string {
    let fontBase64 = '';
    try {
      // 如果安装了 glyph 插件，使用 glyph 服务获取字体
      if (config.useFont) {
        if (ctx.glyph && config.fontName) {
          const fontDataUrl = ctx.glyph.getFontDataUrl(config.fontName);
          if (fontDataUrl) {
            // Data URL 格式: data:font/truetype;charset=utf-8;base64,xxxxx
            // 提取 base64 部分
            fontBase64 = fontDataUrl.split(',')[1];
            logInfo(`使用 glyph 字体：${config.fontName}`);
          } else {
            logger.warn(`未找到字体: ${config.fontName}，将使用系统默认字体`);
          }
        }
      }
    } catch (error) {
      logger.error(`获取字体失败: ${error}`);
    }
    return fontBase64;
  }
  async function renderSignInCalendar(ctx: Context, userId: string, username: string, year: number, month: number): Promise<Buffer> {
    const [record] = await ctx.database.get('deerpipe', { userid: userId });
    const checkinDates = record?.recordtime === String(year) + '-' + month ? record.checkindate : [];
    const calendarDayData = generateCalendarHTML(checkinDates, year, month, h.escape(username));
    // 在实际渲染时获取字体
    const fontBase64 = getFontBase64();
    const fullHTML = `
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>签到日历</title>
<style>
@font-face {
font-family: 'MiSans';
src: url(data:font/truetype;charset=utf-8;base64,${fontBase64}) format('truetype');
}
* {
font-family: 'MiSans', sans-serif;
}
.calendar {
width: 320px;
margin: 20px;
border: 1px solid #ccc;
padding: 10px;
box-sizing: border-box;
}
.calendar-header {
font-weight: bold;
font-size: 18px;
margin-bottom: 5px;
text-align: left;
}
.calendar-subheader {
text-align: left;
margin-bottom: 10px;
}
.weekdays {
display: grid;
grid-template-columns: repeat(7, 1fr);
text-align: center;
font-size: 12px;
margin-bottom: 5px;
}
.calendar-grid {
display: grid;
grid-template-columns: repeat(7, 1fr);
gap: 5px;
}
.calendar-day {
position: relative;
text-align: center;
}
.deer-image {
width: 100%;
height: auto;
}
.check-image {
position: absolute;
top: 0;
left: 0;
width: 100%;
height: auto;
}
.day-number {
position: absolute;
bottom: 2px;
left: 2px;
font-size: 14px;
color: black;
}
.multiple-sign {
position: absolute;
bottom: -2px;
right: 0px;
font-size: 12px;
color: red;
font-weight: bold;
}
</style>
</head>
<body>
${calendarDayData}
</body>
</html>
`;
    const page = await ctx.puppeteer.page();
    try {
      await page.setContent(fullHTML, { waitUntil: 'domcontentloaded' });
      // 等待日历元素加载完成
      await page.waitForSelector('.calendar', { timeout: 5000 });
      const calendarElement = await page.$('.calendar');
      const imgBuf = await calendarElement.screenshot({ captureBeyondViewport: false });
      return imgBuf;
    } finally {
      await page.close();
    }
  }
  function generateCalendarHTML(checkinDates: string[], year: number, month: number, username: string) {
    const daysInMonth = new Date(year, month, 0).getDate();
    let calendarHTML = `
<div class="calendar">
<div class="calendar-header">${year}-${month.toString().padStart(2, '0')} 签到</div>
<div class="calendar-subheader">${username}</div>
<div class="weekdays">
<div>日</div><div>一</div><div>二</div><div>三</div><div>四</div><div>五</div><div>六</div>
</div>
<div class="calendar-grid">
`;
    const startDay = new Date(year, month - 1, 1).getDay();
    for (let i = 0; i < startDay; i++) {
      calendarHTML += `<div></div>`;
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const dayRecord = checkinDates.find(date => date.startsWith(`${day}=`) || date === `${day}`);
      const [dayStr, countStr] = dayRecord ? dayRecord.split('=') : [null, null];
      const count = countStr ? parseInt(countStr) : 1;
      const checkedIn = dayRecord !== undefined;
      calendarHTML += `
<div class="calendar-day">
<img src="data:image/png;base64,${calendarpngimagebase64_1}" class="deer-image" alt="Deer">
${checkedIn ? `<img src="data:image/png;base64,${calendarpngimagebase64_2}" class="check-image" alt="Check">` : ''}
<div class="day-number">${day}</div>
${checkedIn && count > 1 ? `<div class="multiple-sign">×${count}</div>` : ''}
</div>
`;
    }
    calendarHTML += `
</div>
</div>
`;
    return calendarHTML;
  }
  return { getFontBase64, renderSignInCalendar };
}
