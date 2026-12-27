import { ImageSource } from 'koishi-plugin-booru';
import type { Context } from 'koishi';
import { Schema } from 'koishi';
import { createDownloader } from './images';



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
  // 兼容旧配置，显式填写的新开关优先。
  Schema.transform(Schema.object({ consoleinfo: Schema.boolean(), debugLogging: Schema.boolean() }),
    (data): { debugLogging?: boolean } => data.debugLogging == null && data.consoleinfo != null ? { debugLogging: data.consoleinfo } : {}, true).hidden(),
  Schema.object({
    APItable: Schema.array(
      Schema.object({
        label: Schema.string().required().description('图源标签'),
        APIurl: Schema.string().required().description('API / URL 地址'),
        weight: Schema.number().min(1).max(100).default(1).description('权重'),
        // tags: Schema.array(Schema.string()).default([]).description('支持的标签'),
      })
    ).role('table').description('多图源配置表'),
    maxCount: Schema.natural().min(1).max(20).default(5).description('单次最多获取的图片数'),
    concurrency: Schema.natural().min(1).max(8).default(3).description('所有图源共用的并发数'),
    timeout: Schema.natural().min(1000).max(60000).default(10000).role('ms').description('单次请求超时'),
    maxSizeMB: Schema.natural().min(1).max(32).default(8).description('单张图片大小上限（MiB）'),
    debugLogging: Schema.boolean().default(false).description('日志调试模式'),
    UserInfoCommand: Schema.string().description('图源标签').default("booru"),
  }),
]);

export type PluginConfig = ReturnType<typeof Config>;

export const apply = (ctx: Context, config: PluginConfig) => {
  const download = createDownloader(ctx, config);
  const loggerinfo = (message: string) => {
    if (config.debugLogging) {
      ctx.logger.info(message);
    }
  };

  // 添加中间件，记录用户信息
  ctx.middleware((session, next) => {
    if (config.debugLogging) {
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
      const count = Math.min(config.maxCount, Math.max(1, Math.trunc(query.count) || 1));
      const images = await Promise.all(Array.from({ length: count }, async () => {
        try {
          const original = await download(this.config.APIurl);
          if (original && ctx.scope.isActive) return { urls: { original }, pageUrl: this.config.APIurl, nsfw: false };
        } catch (error) {
          if (ctx.scope.isActive) ctx.logger.warn('[%s] 图片获取失败：%s', this.config.label, error instanceof Error ? error.message.replace(/https?:\/\/\S+/g, '[图源]') : '请求失败');
        }
      }));
      const results = images.filter(image => image !== undefined);
      if (ctx.scope.isActive) loggerinfo(`[${this.config.label}] 成功获取 ${results.length}/${count} 张图片`);
      return results;
    }
  }

  for (const sourceConfig of config.APItable) {
    // ImageSource 构造时已注册到当前上下文
    new CustomizeImageSource(ctx, {
      label: sourceConfig.label,
      APIurl: sourceConfig.APIurl,
      weight: sourceConfig.weight,
      proxyAgent: undefined,
    });
  }
};
