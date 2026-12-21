import { ImageSource } from 'koishi-plugin-booru';
import type { Context } from 'koishi';
import { Schema, Logger } from 'koishi';



export const inject = ['booru'];
export const name = 'booru-custom-api';
export const usage = `
<!DOCTYPE html>
<html>
<body>
  <h2>功能特性</h2>
  <ul>
    <li>支持多个图源并行配置</li>
    <li>基于标签的图源过滤系统</li>
    <li>权重控制请求优先级</li>
    <li>并发请求API</li>
  </ul>

  <h3>示例配置：</h3>

  <table border="1">
    <tr>
      <th>图源标签</th>
      <th>API / URL 地址</th>
      <th>权重</th>
    </tr>
    <tr>
      <td>moe</td>
      <td>https://t.mwm.moe/mp</td>
      <td>1</td>
    </tr>
  </table>

  <h2>使用示例</h2>

  <pre><code>
booru -l &lt;标签&gt;
  </code></pre>

  <h3>具体使用示例：</h3>
  <table border="1">
    <tr>
      <th>指令</th>
      <th>触发图源</th>
      <th>匹配逻辑</th>
    </tr>
    <tr>
      <td><code>booru -l moe</code></td>
      <td>https://t.mwm.moe/mp</td>
      <td>匹配label包含"moe"的图源</td>
    </tr>
  </table>

  <h2>注意事项</h2>
  <ul>
    <li>标签匹配需要完全一致（区分大小写）</li>
    <li>权重值影响图源的调用优先级（标签相同时）</li>
    <li>本地图源需要额外配置本地服务器</li>
  </ul>
</body>
</html>


`;

export const Config = Schema.intersect([
  Schema.object({
    APItable: Schema.array(
      Schema.object({
        label: Schema.string().required().description('图源标签'),
        APIurl: Schema.string().required().description('API / URL 地址'),
        weight: Schema.number().min(1).max(100).default(1).description('权重'),
        // tags: Schema.array(Schema.string()).default([]).description('支持的标签'),
      })
    ).role('table').description('多图源配置表'),
    consoleinfo: Schema.boolean().default(false).description('日志调试模式'),
    UserInfoCommand: Schema.string().description('图源标签').default("booru"),
  }),
]);

export type PluginConfig = ReturnType<typeof Config>;

export const apply = (ctx: Context, config: PluginConfig) => {
  const loggerinfo = (message) => {
    if (config.consoleinfo) {
      ctx.logger.info(message);
    }
  };

  // 添加中间件，记录用户信息
  ctx.middleware((session, next) => {
    if (config.consoleinfo) {
      const content = session.stripped.content.trim();
      if (content.includes(config.UserInfoCommand)) {
        ctx.logger.info(`[User Info] User ID: ${session.userId}, User Name: ${session.username}, Content: ${content}`);
      }
    }
    return next();
  }, true);

  class CustomizeImageSource extends ImageSource<ImageSource.Config & { APIurl: string }> {
    constructor(ctx: Context, config: ImageSource.Config & { APIurl: string }) {
      super(ctx, config);
      this.languages = ['custom'];
      this.source = config.label;
      this.config = config;
    }

    async get(query: ImageSource.Query) {
      try {
        const count = query.count || 1;
        loggerinfo(`[${this.config.label}] 开始请求 ${count} 张图片`);

        // 创建多个并发的请求
        const requests = Array.from({ length: count }, (_, i) => {
          loggerinfo(`[${this.config.label}] 正在请求第 ${i + 1} 张图片`);
          return this.ctx.http.get(this.config.APIurl)
            .then(response => {
              loggerinfo(`[${this.config.label}] 第 ${i + 1} 张图片获取成功`);
              return {
                urls: {
                  original: this.parseImageUrl(response),
                },
                pageUrl: this.parsePageUrl(response),
                nsfw: this.checkNSFW(response),
              };
            })
            .catch(error => {
              this.ctx.logger.error(`[${this.config.label}] 第 ${i + 1} 张图片失败: ${error.message}`);
              return null; // 返回 null 表示请求失败
            });
        });

        // 等待所有请求完成
        const images = await Promise.all(requests);

        // 过滤掉失败的请求
        const successfulImages = images.filter(image => image !== null);

        loggerinfo(`[${this.config.label}] 成功获取 ${successfulImages.length} 张图片`);
        loggerinfo(`----------------------------------------------------------`);
        return successfulImages;
      } catch (error) {
        this.ctx.logger.error(`[${this.config.label}] 请求失败: ${error.message}`);
        return [];
      }
    }

    parseImageUrl(response) {
      // 将二进制数据转换为Base64
      const base64 = Buffer.from(response).toString('base64');
      return `data:image/jpeg;base64,${base64}`;
    }

    parsePageUrl(item) {
      return this.config.APIurl;
    }

    checkNSFW(item) {
      return false;
    }
  }

  for (const sourceConfig of config.APItable) {
    ctx.booru.register(new CustomizeImageSource(ctx, {
      label: sourceConfig.label,
      APIurl: sourceConfig.APIurl,
      weight: sourceConfig.weight,
      proxyAgent: undefined,
      // tags: sourceConfig.tags,
    }));
  }
};
