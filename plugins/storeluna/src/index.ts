import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as url from 'node:url';
import { Context, Schema } from 'koishi';
import type {} from '@koishijs/plugin-server';
import { randomUUID } from 'node:crypto';
import { createRegistry } from './registry';
import { Requests } from './requests';

export const inject = {
  required: ["server"]
};
export const name = 'storeluna';
export const reusable = true;
export const usage = `

---

## 使用前

请你明确本插件的功能性：为长期挂载的koishi实例提供稳定的market镜像源

但是作为日常：我们更推荐您使用网络镜像源！

推荐使用：Q78KG（全球）：https://koishi-registry.yumetsuki.moe/index.json

---

<p>提供基于规则过滤的插件市场镜像服务，支持本地/远程数据源</p>
<p>提供生成插件市场镜像文件的工作模式，用于本地文件挂载，让你的market再也不 *无法连接到插件市场*</p>

## 算法参考

爬取模式的算法参考： [Hoshino-Yumetsuki/koishi-registry](https://github.com/Hoshino-Yumetsuki/koishi-registry)。

---

<li><a href="https://github.com/shangxueink/koishi-shangxue-apps/tree/main/plugins/storeluna" target="_blank">点我查看完整项目 README</a></li>

<li><a href="https://forum.koishi.xyz/t/topic/10511/2" target="_blank">点我查看 论坛插件使用教程（本地镜像源）</a></li>


---

为了更稳定与避免部分网络问题，部分方法暂未与原项目算法跟进：（更多的是npmjs访问问题）
- 部分npmjs已经declare的包在npmminnor上却正常使用。本插件仍全部使用npmminnor数据。


---
`;

export const Config = Schema.intersect([
  // 兼容旧配置，显式填写的新开关优先。
  Schema.transform(Schema.object({ progressinfo: Schema.boolean(), progressLogging: Schema.boolean() }),
    (data): { progressLogging?: boolean } => data.progressLogging == null && data.progressinfo != null ? { progressLogging: data.progressinfo } : {}, true).hidden(),
  Schema.transform(Schema.object({ consoleinfo: Schema.boolean(), debugLogging: Schema.boolean() }),
    (data): { debugLogging?: boolean } => data.debugLogging == null && data.consoleinfo != null ? { debugLogging: data.consoleinfo } : {}, true).hidden(),
  Schema.object({
    type: Schema.union([
      Schema.const('URL').description('挂载模式（从镜像 定时获取）'),
      Schema.const('NPM').description('本地镜像初始化（爬取生成JSON）').experimental(),
    ]).default("URL").description('工作模式'),
  }).description("工作模式设置"),

  Schema.object({
    upstream: Schema.string().default("https://registry.koishi.chat/index.json").role('link').description("上游数据源地址，支持：<br>• HTTP URL （插件市场镜像）<br>• 本地文件路径 （插件市场镜像的JSON文件）"),
    path: Schema.string().default("/storeluna/index.json").description("监听路径，默认：http://localhost:5140/storeluna/index.json<br>可以填入`market`插件 以实现使用此镜像"),
    syncInterval: Schema.number().default(3600).min(0).description("数据 同步/请求 间隔（秒）`0 代表不更新`<br>从`upstream`定时获取。若`upstream`为本地地址 则定时从npm爬取"),
    reportInterval: Schema.number().default(0).min(0).description("统计数据——日志报告间隔（秒）`0 代表不报告`"),
    reportTemplate: Schema.string().role('textarea', { rows: [2, 4] }).default("访问量: {visits} 📈 | 同步次数: {syncs} 🔄 | 成功次数: {success} ✅ | 过滤插件: {filtered} 🛠️").description("统计日志报告——模板<br>效果：定时在日志打印"),
    filterUnsafe: Schema.boolean().default(false).description("过滤不安全插件（过滤 insecure 标记的插件）"),
    enableFilter: Schema.boolean().default(false).description("启用规则过滤功能"),
  }).description("挂载设置"),
  Schema.union([
    Schema.object({
      enableFilter: Schema.const(false),
    }),
    Schema.object({
      enableFilter: Schema.const(true),
      blacklist: Schema.array(String).role('table').description("屏蔽插件关键词（支持正则）"),
      whitelist: Schema.array(String).role('table').description("白名单关键词（优先级高于黑名单）"),
    }),
  ]),

  Schema.object({
    searchaddress: Schema.union([
      Schema.const('https://registry.npmjs.org/').description('官方 NPM 镜像 (registry.npmjs.org)'),
      Schema.const('https://registry.npmmirror.com/').description('淘宝 NPM 镜像 (registry.npmmirror.com)'),
    ]).default('https://registry.npmmirror.com/').description("使用的 NPM 平台地址<br>暂时仅支持npm淘宝镜像源，官方源有严重的问题").disabled().role('radio'),
    bundlePath: Schema.string().default('./bundle.json').description("分类文件（bundle.json）的相对路径。相对于本插件的`index.js`目录<br>存本地是为了解决网络问题，原地址：https://koishi-registry.github.io/categories/bundle.json<br>默认使用本地json。若此项非默认值，则使用网络json"),
    responsetimeout: Schema.number().default(25).min(10).description("请求数据的超时时间（秒）"),
    retryDelay: Schema.number().default(1).min(0.1).description("请求失败时的重试间隔（秒）"),
    maxRetries: Schema.number().default(3).min(1).description("最大重试次数"),
    detailConcurrency: Schema.number().default(8).min(1).max(16).step(1).description("同时请求的 NPM 包详情数量"),
  }).description("爬取设置"),

  Schema.object({
    cacheJSONpath: Schema.string().default("./data/storeluna/index.json").description("从npm平台搜索整合的数据 缓存文件 保存地址。<br>相对路径，相对于koishi根目录"),
    packagelinks: Schema.boolean().default(false).description("包地址是否根据`searchaddress`自动修改。<br>开启后，如果你使用`registry.npmmirror.com`则会生成的是`https://npmmirror.com/package/***`"),
    repositoryWithoutHomepage: Schema.boolean().default(true).description("为仅有`homepage`地址的包，添加`repository`地址"),
  }).description("JSON输出设置"),

  Schema.object({
    progressLogging: Schema.boolean().default(true).description("NPM拉取进度的日志输出"),
    debugLogging: Schema.boolean().default(false).description("日志调试模式"),
  }).description("开发者设置"),

]);


export type Config = ReturnType<typeof Config>;

interface MarketItem {
  shortname: string;
  insecure?: boolean;
  package: {
    description?: string;
    publisher?: { email?: string };
  };
}

export async function apply(ctx: Context, config: Config) {

  const loggerinfo = (message: string) => {
    if (config.debugLogging) {
      ctx.logger.info(message);
    }
  };

  const requests = new Requests(ctx, config.responsetimeout * 1000);
  const progress = ctx.logger('storeluna-updating');
  const fetchKoishiPlugins = createRegistry(config, requests, {
    debug: loggerinfo,
    info: message => progress.info(message),
    error: (message, error) => ctx.logger.error(message, error),
  });

  // 完整写入临时文件后再替换，取消时保留上次缓存。
  async function saveMarketData(data: MarketItem[]) {
    const output = { time: new Date().toUTCString(), total: data.length, version: 1, objects: data };
    const file = path.resolve(ctx.baseDir, config.cacheJSONpath);
    const temporary = file + '.' + randomUUID() + '.tmp';
    await fs.mkdir(path.dirname(file), { recursive: true });
    requests.check();
    try {
      await fs.writeFile(temporary, JSON.stringify(output, null, 2), 'utf8');
      requests.check();
      await fs.rename(temporary, file);
    } finally {
      await fs.rm(temporary, { force: true });
    }
    progress.info('数据已保存到文件：' + file);
  }

  // 规则按实例编译，避免逐包重复构建正则。
  function compile(rules?: string[]) {
    return (rules ?? []).map(rule => new RegExp(rule, 'i'));
  }
  const blacklist = config.enableFilter ? compile(config.blacklist) : [];
  const whitelist = config.enableFilter ? compile(config.whitelist) : [];

  // 数据过滤逻辑
  function applyFilters(data: MarketItem[]): [MarketItem[], number] {
    const originalCount = data.length;

    data = data.filter(item => {
      if (config.filterUnsafe && item.insecure) return false;
      return !checkRules(item, blacklist) || checkRules(item, whitelist);
    });

    ctx.logger.info(`过滤完成，原始插件数：${originalCount} → 当前插件数：${data.length}`);
    return [data, originalCount - data.length];
  }

  // 规则检查工具函数
  function checkRules(item: MarketItem, rules: RegExp[]) {
    return rules.some(regex => regex.test(item.shortname)
      || regex.test(item.package.description ?? '')
      || regex.test(item.package.publisher?.email ?? ''));
  }

  // 状态统计
  const stats = {
    visits: 0,
    syncs: 0,
    success: 0,
    filtered: 0,
  };

  // 主数据缓存, 立即初始化
  let marketData = {
    time: new Date().toUTCString(),
    total: 0,
    version: 1,
    objects: new Array<MarketItem>(),
  };

  // 同步期间跳过重叠的定时触发
  let updating: Promise<void> | undefined;
  const upstream = config.upstream ?? '';
  const local = upstream.startsWith('file://') || path.isAbsolute(upstream);

  async function update(npm: boolean) {
    if (npm) {
      const plugins = await fetchKoishiPlugins();
      requests.check();
      const [objects, filtered] = applyFilters(plugins);
      await saveMarketData(objects);
      requests.check();
      marketData = { time: new Date().toUTCString(), total: objects.length, version: 1, objects };
      stats.filtered = filtered;
      if (config.type === 'NPM') {
        progress.info('请将工作模式改为从上游镜像获取，并填入上面的文件路径。');
      }
    } else {
      const raw = local
        ? await fs.readFile(upstream.startsWith('file://') ? url.fileURLToPath(upstream) : upstream, 'utf8')
        : await requests.get(upstream);
      requests.check();
      const loaded = JSON.parse(raw);
      const items = loaded.objects ?? loaded;
      if (!Array.isArray(items)) throw new Error('上游市场数据格式错误');
      const [objects, filtered] = applyFilters(items);
      marketData = { time: loaded.time || new Date().toUTCString(), total: objects.length, version: 1, objects };
      stats.filtered = filtered;
    }
    stats.success++;
    ctx.logger.info('同步成功，插件总数：' + marketData.total);
  }

  function synchronize(npm: boolean) {
    if (requests.disposed || updating) return updating;
    stats.syncs++;
    updating = update(npm).catch(error => {
      if (!requests.disposed) ctx.logger.error('同步失败', error);
    }).finally(() => { updating = undefined; });
    return updating;
  }

  ctx.on('ready', async () => {
    if (requests.disposed) return;
    if (config.type === 'NPM') {
      void synchronize(true);
    } else {
      await synchronize(false);
      if (requests.disposed) return;
      ctx.server.get(config.path, (request) => {
        request.status = stats.success ? 200 : 503;
        request.body = stats.success ? marketData : { message: 'Market data is still loading.' };
        stats.visits++;
      });
      // 路由可用后再刷新市场服务
      ctx.inject(['console', 'console.services.market'], async (ctx) => {
        const consoleService = ctx.get('console') as {
          services?: { market?: { _error: unknown; start(): unknown } }
        } | undefined;
        loggerinfo("强制刷新 market 插件中...");
        if (consoleService && consoleService.services && consoleService.services.market) {
          const marketService = consoleService.services.market;
          marketService['_error'] = null;
          await marketService.start();
        }
      });
      if (config.syncInterval > 0) {
        ctx.setInterval(() => { void synchronize(local); }, config.syncInterval * 1000);
      }
    }

    if (config.reportInterval > 0) {
      ctx.setInterval(() => {
        const report = config.reportTemplate
          .replace('{visits}', String(stats.visits))
          .replace('{syncs}', String(stats.syncs))
          .replace('{success}', String(stats.success))
          .replace('{filtered}', String(stats.filtered));
        ctx.logger.info(report);
      }, config.reportInterval * 1000);
    }
  });

  ctx.on('dispose', () => {
    requests.dispose();
    return updating;
  });
}
