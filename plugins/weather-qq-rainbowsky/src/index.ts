import type { Context } from 'koishi';
import * as koishi from 'koishi';
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
const logger = new koishi.Logger('weather-qq-rainbowsky');
export const name = "weather-qq-rainbowsky";
export const usage = `
[推荐搭配定时插件使用哦](/market?keyword=schedule)
`;

export const Config = koishi.Schema.object({
  defaultDatenumber: koishi.Schema.number()
    .description('多日天气查询时 返回的天气天数。请填入1到15的正整数。')
    .default(3),
});
// 源码热重载和发布版本共用 lib 目录中的城市表。
async function loadCities(file: string, separator: string, idFirst: boolean) {
  const table = new Map<string, string>();
  const content = await readFile(path.resolve(__dirname, '../lib', file), 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const [first, second] = line.split(separator);
    const [name, id] = idFirst ? [second, first] : [first, second];
    if (name && id && /^\d+$/.test(id.trim())) table.set(name.trim(), id.trim());
  }
  return table;
}

async function queryWeatherPrimary(city: string, config: PluginConfig, ctx: Context, cities: Map<string, string>) {
  const cityid = cities.get(city);
  if (!cityid) {
    return "无法找到该城市的cityid，请输入正确的城市名称。";
  }
  const url = `http://t.weather.itboy.net/api/weather/city/${cityid}`;
  try {
    const response = await ctx.http(url);
    //logger.error(response);
    if (response.status === 200) {
      const { cityInfo, data } = response.data;
      const updateTime = cityInfo.updateTime;
      let weatherReport = `地区：${cityInfo.city}\n (更新时间：${updateTime})\n`;
      const days = config.defaultDatenumber || 3;
      for (let i = 0; i < Math.min(data.forecast.length, days); i++) {
        const forecast = data.forecast[i];
        weatherReport += `☁️==================\n` +
          `日期：${forecast.ymd} (周${forecast.week.replace('星期', '')})\n` +
          `天气：${forecast.type}\n` +
          `温度：${forecast.low.replace('低温 ', '')} - ${forecast.high.replace('高温 ', '')}\n` +
          `风向：${forecast.fx}\n` +
          `风力：${forecast.fl}\n`;
      }
      return weatherReport;
    } else {
      return "获取天气信息失败，请检查输入的城市名称是否正确。";
    }
  } catch (error) {
    logger.error("查询天气信息时发生错误:", error instanceof Error ? error.message : String(error));
    return `查询天气信息时出错: ${error instanceof Error ? error.message : String(error)}，请稍后重试。`;
  }
}
async function queryWeatherSecondary(city: string, ctx: Context, codes: Map<string, string>) {
  let adcode = codes.get(city);
  if (!adcode && city) {
    for (const [name, code] of codes) {
      if (name.includes(city)) adcode = code;
    }
  }
  if (!adcode) {
    return "无法找到该城市的adcode，请输入正确的城市名称。";
  }
  const url = `https://www.haotechs.cn/ljh-wx/weather?adcode=${adcode}`;
  try {
    const response = await ctx.http(url);
    if (response.status === 200) {
      const data = response.data;
      if (data.code === 0 && data.message === '操作成功！' && data.result) {
        const { province, city, weather, temperature, winddirection, windpower, humidity, reporttime } = data.result;
        let weatherInfo = `地区：${province}${city}\n报告时间：\n${reporttime}\n☁️==================\n天气：${weather}\n温度：${temperature}℃\n风向：${winddirection}风\n风力：${windpower}级\n湿度：${humidity}%`;
        return weatherInfo;
      } else {
        return "获取天气信息失败，请检查输入的城市名称是否正确。";
      }
    } else {
      return "查询天气信息时出错，服务器返回状态码：" + response.status;
    }
  } catch (error) {
    return "查询天气信息时出错，请稍后重试。";
  }
}
export type PluginConfig = ReturnType<typeof Config>;

export async function apply(ctx: Context, config: PluginConfig) {
  const [cities, codes] = await Promise.all([
    loadCities('cityid.txt', '=', true),
    loadCities('adcode.txt', '\t', false),
  ]);
  if (!ctx.scope.isActive) return;
  ctx.command("weather-qq-rainbowsky")
  ctx.command("weather-qq-rainbowsky/weather-未来天气 <city>")
    .action(async ({ session }, city) => {
      const weatherInfo = await queryWeatherPrimary(city, config, ctx, cities);
      await session.send(weatherInfo);
    });
  ctx.command("weather-qq-rainbowsky/weather-当日天气 <city>")
    .action(async ({ session }, city) => {
      const weatherInfo = await queryWeatherSecondary(city, ctx, codes);
      await session.send(weatherInfo);
    });
}
