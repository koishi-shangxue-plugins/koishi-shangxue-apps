import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { Config } from './index';
import type { Requests } from './requests';
import { calculatePackageScore } from './scoring';

interface RegistryPerson { name?: string; email?: string; url?: string }
interface SearchResult {
  package: { name: string }
  downloads?: { all?: number; lastMonth?: number }
  dependents?: number
}

interface RegistryLog {
  debug(message: string): void;
  info(message: string): void;
  error(message: string, error?: unknown): void;
}

export function createRegistry(config: Config, requests: Requests, log: RegistryLog) {
  // 获取包的短名称
  function getPackageShortname(name: string) {
    if (name.startsWith('@koishijs/')) {
      return name.replace('@koishijs/plugin-', '')
    } else if (name.startsWith('@')) {
      const [scope, pkgName] = name.split('/')
      return `${scope}/${pkgName.replace('koishi-plugin-', '')}`
    } else {
      return name.replace('koishi-plugin-', '')
    }
  }

  // 验证包是否为官方包
  function isVerifiedPackage(name: string) {
    return name.startsWith('@koishijs/')
  }

  async function fetchWithRetry(url: string) {
    const retries = Math.max(1, Math.floor(config.maxRetries));
    for (let i = 0; i < retries; i++) {
      try {
        return JSON.parse(await requests.get(url));
      } catch (error) {
        requests.check();
        log.debug('请求失败 ' + (i + 1) + '/' + retries + ' ' + url + ' ' + String(error));
        if (i === retries - 1) throw error;
        await requests.wait(config.retryDelay * 1000 * (i + 1));
      }
    }
  }

  // 确保 NPM 地址以 / 结尾
  function normalizeNpmUrl(url: string) {
    return url.endsWith('/') ? url : url + '/';
  }

  // 获取分类数据
  const CATEGORIES_API_URL = 'https://koishi-registry.github.io/categories/bundle.json';
  let categoriesCache: Map<string, string> | null = null;
  let categoriesLoading: Promise<Map<string, string>> | null = null;

  async function fetchCategories() {
    try {
      let categoryData: Record<string, string[]>;
      if (config.bundlePath === "./bundle.json") {
        // 使用本地文件路径
        const bundlePath = path.resolve(__dirname, config.bundlePath);
        const bundleContent = await fs.readFile(bundlePath, 'utf8');
        categoryData = JSON.parse(bundleContent);
      } else {
        // 使用远程 URL
        categoryData = await fetchWithRetry(CATEGORIES_API_URL);
      }

      const categories = new Map<string, string>();
      for (const [category, plugins] of Object.entries(categoryData)) {
        for (const plugin of plugins) {
          categories.set(plugin.trim(), category);
        }
      }
      return categories;
    } catch (error) {
      requests.check();
      log.error('分类数据加载失败（已尝试所有重试）:', error);
      return new Map<string, string>(); // 加载失败时返回一个空的 Map
    }
  }


  async function loadCategories() {
    if (categoriesCache) {
      return categoriesCache;
    }
    if (categoriesLoading) {
      return await categoriesLoading;
    }
    categoriesLoading = fetchCategories();
    try {
      categoriesCache = await categoriesLoading;
      return categoriesCache;
    } finally {
      categoriesLoading = null;
    }
  }

  async function getCategory(packageName: string) {
    const categories = await loadCategories();
    return categories.get(packageName) || 'other';
  }

  // 获取单个包的详细信息
  async function fetchPackageDetails(name: string, searchResult: { downloads?: { all?: number; lastMonth?: number }; dependents?: number }) {
    try {
      const npmUrl = normalizeNpmUrl(config.searchaddress);
      const pkgUrl = `${npmUrl}${name}`;
      const pkgData = await fetchWithRetry(pkgUrl);

      const latestVersion = pkgData['dist-tags']?.latest;
      const versionInfo = pkgData.versions?.[latestVersion];
      if (!versionInfo) return null;

      // 检查包是否被弃用
      if (versionInfo.deprecated || pkgData.deprecated) {
        return null;
      }

      // 检查是否有 peerDependencies
      const peerDeps = versionInfo.peerDependencies || {};
      if (!peerDeps.koishi) {
        return null;
      }

      const koishiManifest = versionInfo.koishi || pkgData.koishi || {};
      if (koishiManifest.hidden === true || koishiManifest.description?.hidden !== undefined) {
        return null;
      }

      const timeInfo = pkgData.time || {};
      const publisher = {
        name: versionInfo._npmUser?.name || '',
        email: versionInfo._npmUser?.email || '',
        username: versionInfo._npmUser?.name || ''
      };

      const maintainers = (pkgData.maintainers || []).map((maintainer: RegistryPerson) => ({
        name: maintainer.name || '',
        email: maintainer.email || '',
        username: maintainer.name || ''
      }));

      const contributors = Array.isArray(versionInfo.contributors) ? versionInfo.contributors.map(
        (contributor: RegistryPerson | string) => {
          if (typeof contributor === 'string') {
            return { name: contributor }
          }
          return {
            name: contributor.name || '',
            email: contributor.email || '',
            url: contributor.url || '',
            username: contributor.name || ''
          }
        }
      ) : [];


      const npmLink = config.packagelinks
        ? (config.searchaddress.startsWith("https://registry.npmjs.org") ? `https://www.npmjs.com/package/${name}` : `https://npmmirror.com/package/${name}`)
        : `https://www.npmjs.com/package/${name}`; // 默认使用官方 NPM 链接


      const packageLinks: Record<string, string> = {
        npm: npmLink,
      };
      if (versionInfo.bugs?.url) {
        packageLinks.bugs = versionInfo.bugs.url;
      }

      let repoUrl = null;
      if (versionInfo.repository) {
        if (typeof versionInfo.repository === 'object' && versionInfo.repository.url) {
          repoUrl = versionInfo.repository.url;
        } else if (typeof versionInfo.repository === 'string') {
          repoUrl = versionInfo.repository;
        }
      }

      // 处理 homepage 和 repository
      if (versionInfo.homepage) {
        packageLinks.homepage = versionInfo.homepage;
      } else if (config.repositoryWithoutHomepage && repoUrl) {
        const homepageUrl = repoUrl.replace(/^git\+/, ''); // 移除 "git+" 前缀
        packageLinks.homepage = homepageUrl;
      }

      if (repoUrl) {
        packageLinks.repository = repoUrl;
      }



      const isVerified = isVerifiedPackage(name);
      const shortname = getPackageShortname(name);

      if (!koishiManifest.description) {
        koishiManifest.description = { zh: versionInfo.description || '' };
      }

      const score = calculatePackageScore({
        packageInfo: searchResult,
        versionInfo,
        timeInfo,
        maintainers,
        contributors,
        packageLinks
      });

      const downloads = {
        lastMonth: searchResult.downloads?.all || 0 // 如果有下载量数据
      };
      const isInsecure = koishiManifest.insecure === true;

      // 获取分类
      const category = await getCategory(name);

      return {
        category: category || 'other',
        shortname,
        createdAt: timeInfo.created,
        updatedAt: timeInfo.modified,
        updated: timeInfo.modified,
        portable: false, // 根据需要设置
        verified: isVerified,
        score,
        rating: score.final,
        license: versionInfo.license || pkgData.license || '',
        package: {
          name,
          keywords: versionInfo.keywords || [],
          version: latestVersion,
          description: versionInfo.description || '',
          publisher,
          maintainers,
          license: versionInfo.license || pkgData.license || '',
          date: timeInfo[latestVersion],
          links: packageLinks,
          contributors
        },
        flags: {
          insecure: isInsecure ? 1 : 0
        },
        manifest: koishiManifest,
        publishSize: versionInfo.dist?.unpackedSize || 0,
        installSize: versionInfo.dist?.size || 0,
        dependents: 0, // 根据需要设置
        downloads,
        insecure: isInsecure,
        ignored: false
      };
    } catch (error) {
      requests.check();
      log.error(`Error fetching ${name}:`, error);
      return null;
    }
  }

  // 从 NPM 搜索并获取 Koishi 插件列表
  async function fetchKoishiPlugins() {
    // 预加载分类
    await loadCategories();
    requests.check();

    const plugins: NonNullable<Awaited<ReturnType<typeof fetchPackageDetails>>>[] = [];
    let fromOffset = 0;
    const size = 250; // 每次请求的数量
    let totalPackages = null;
    // 添加防抖动
    let lastRequestTime = 0;
    const requestInterval = 200; // 200毫秒间隔

    while (true) {
      const now = Date.now();
      const timeSinceLastRequest = now - lastRequestTime;

      if (timeSinceLastRequest < requestInterval) {
        await requests.wait(requestInterval - timeSinceLastRequest);
      }

      const npmUrl = normalizeNpmUrl(config.searchaddress);
      const params = new URLSearchParams({
        text: 'koishi-plugin-', // 搜索关键词
        size: String(size),
        from: String(fromOffset)
      });

      const searchUrl = `${npmUrl}-/v1/search?${params}`;

      lastRequestTime = Date.now(); // 更新请求时间
      const data = await fetchWithRetry(searchUrl);

      if (!totalPackages) {
        totalPackages = data.total;
      }

      const results: SearchResult[] = Array.isArray(data.objects) ? data.objects : [];
      if (!results.length) break;

      // 过滤出有效的包
      const validPackages = results
        .filter(result => /^(?:@[^/]+\/koishi-plugin-|@koishijs\/plugin-|koishi-plugin-)[\w-]+/.test(result.package?.name))
        .map(result => ({
          name: result.package.name,
          result: {
            ...result,
            downloads: result.downloads || { all: 0 } // 获取下载量
          }
        }));

      // 按索引领取任务，保留搜索结果顺序，失败或卸载后不再继续发起请求。
      type Detail = Awaited<ReturnType<typeof fetchPackageDetails>>;
      const batchResults: Detail[] = [];
      let cursor = 0;
      const limit = Math.min(validPackages.length, Math.max(1, Math.min(16, Math.floor(config.detailConcurrency || 8))));
      async function worker() {
        while (cursor < validPackages.length) {
          requests.check();
          const index = cursor++;
          const { name, result } = validPackages[index];
          batchResults[index] = await fetchPackageDetails(name, result);
        }
      }
      await Promise.all(Array.from({ length: limit }, worker));
      requests.check();
      const validResults = batchResults.filter(item => item !== null); // 过滤掉 null 值
      plugins.push(...validResults);

      fromOffset += results.length;
      if (config.progressLogging) {
        log.info(`进度: ${fromOffset}/${totalPackages} | 已收录: ${plugins.length}`);
      }

      if (fromOffset >= totalPackages) break;
    }

    log.info(`\n扫描完成：`);
    log.info(`- 总扫描数量: ${totalPackages}`);
    log.info(`- 最终收录: ${plugins.length}`);

    return plugins;
  }

  return fetchKoishiPlugins;
}
