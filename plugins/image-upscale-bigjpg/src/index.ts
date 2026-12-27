import { BigJpgClient, type TaskResult } from './client';
import { Context, Schema, Universal, h } from 'koishi';

export const name = 'image-upscale-bigjpg';

export const inject = ['i18n', 'logger'];

export const usage = `
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>Bigjpg 图片放大插件使用说明</title>
</head>
<body>
<h2>bigjpg 图片放大</h2>
<ul>
<li>支持将图片通过指定的风格进行放大，支持风格化和降噪处理</li>
<li>支持自动查询任务状态，根据配置返回放大后的图片链接、图片或者原始 JSON 数据</li>
<li>提供灵活的配置选项，包括超时时间、自动查询间隔、自定义提示信息等</li>
<li>提供日志调试功能，帮助用户追踪和解决问题</li>
</ul>

---

<h2>使用方法</h2>
<h3>图片放大指令</h3>
<p>用户可以通过 <code>放大图片</code> 命令来上传并放大图片。可以指定放大风格、降噪程度和放大倍数：</p>
<ul>
<li><strong>指令格式</strong>：</li>
</ul>
<pre><code>/放大图片 -s &lt;style&gt; -n &lt;noise&gt; -x &lt;x2&gt;</code></pre>
<ul>
<li><code>-s &lt;style&gt;</code>：指定放大风格，支持 <code>art</code>（卡通插画）和 <code>photo</code>（照片）。</li>
<li><code>-n &lt;noise&gt;</code>：指定降噪程度，支持 <code>-1</code>（无降噪）、<code>0</code>（低降噪）、<code>1</code>（中降噪）、<code>2</code>（高降噪）、<code>3</code>（最高降噪）。</li>
<li><code>-x &lt;x2&gt;</code>：指定放大倍数，支持 <code>1</code>（2x）、<code>2</code>（4x）、<code>3</code>（8x）、<code>4</code>（16x）。</li>
</ul>
<p>例子：</p>
<pre><code>/放大图片 -s art -n 0 -x 2</code></pre>

<h3>查询任务状态</h3>
<p>用户可以使用 <code>查询任务状态 &lt;taskIds...&gt;</code> 来查询已提交任务的状态。任务状态会根据配置返回图片、链接或者 JSON 数据。</p>
<p>例子：</p>
<pre><code>/查询任务状态 dfed390aaa154bf7a9e10dabf93fd7a9</code></pre>

---

<h2>获取 API 密钥</h2>
<p>在使用本插件之前，你需要前往 <a href="https://bigjpg.com/zh" target="_blank">Bigjpg 官网 https://bigjpg.com/zh</a> 注册并获取 API 密钥。此密钥是调用图片放大服务的必需参数。</p>
<p><a href="https://i0.hdslb.com/bfs/article/e2de1d0d0dea0c9b9ab4a1507202841a312276085.png" target="_blank">点击查看获取 API KEY 图解</a></p>

<p><a href="https://i0.hdslb.com/bfs/article/ea2d3a1aa6a060eb5981ea8b7416e899312276085.png" target="_blank">点击查看 Bigjpg 价格表</a></p>

<hr>
</body>
</html>
`;

export interface Config {
  timeout: number;
  waitTimeout: number;
  apiKeys: string[];
  auto_query: boolean;
  auto_query_time: number;
  query_response_mode: 'text' | 'image' | 'raw';
  debugLogging: boolean;
  wait_text_tip: string;
  bigjpg_style: 'art' | 'photo';
  bigjpg_noise: '-1' | '0' | '1' | '2' | '3';
  bigjpg_x2: '1' | '2' | '3' | '4';
}

export const Config: Schema<Config> = Schema.intersect([
  // 兼容旧配置，显式填写的新开关优先。
  Schema.transform(Schema.object({ loggerinfo: Schema.boolean(), debugLogging: Schema.boolean() }),
    data => ({ debugLogging: data.debugLogging ?? data.loggerinfo ?? false }), true).hidden(),
  Schema.object({
    apiKeys: Schema.array(Schema.string()).description('API 密钥列表（支持多个）').required(),
    timeout: Schema.number().description('等待上传图片的超时时间（单位：秒）').default(30).min(5).max(90),
    waitTimeout: Schema.number().description('等待用户输入图片的超时时间（单位：秒）').default(30).min(5).max(90),
    wait_text_tip: Schema.string().description('提交任务后返回的 文字提示').default(''),
  }).description('基础设置'),
  Schema.object({
    bigjpg_style: Schema.union([
      Schema.const('art').description('卡通插画'),
      Schema.const('photo').description('照片'),
    ]).role('radio').default('art').description('指定放大风格'),
    bigjpg_noise: Schema.union([
      Schema.const('-1').description('无降噪'),
      Schema.const('0').description('低降噪'),
      Schema.const('1').description('中降噪'),
      Schema.const('2').description('高降噪'),
      Schema.const('3').description('最高降噪'),
    ]).role('radio').default('0').description('指定降噪程度'),
    bigjpg_x2: Schema.union([
      Schema.const('1').description('2x'),
      Schema.const('2').description('4x'),
      Schema.const('3').description('8x'),
      Schema.const('4').description('16x'),
    ]).role('radio').default('2').description('指定放大倍数'),
  }).description('默认请求设置'),
  Schema.object({
    auto_query: Schema.boolean().default(true).description('开启后，提交放大任务后，自动检查任务，返回图片'),
    auto_query_time: Schema.number().description('自动检查任务的时间间隔（单位：秒）').default(10).min(1).max(600),
    query_response_mode: Schema.union([
      Schema.const('text').description('仅返回放大后的图片链接（这个可能安全点）'),
      Schema.const('image').description('直接为发送放大后的图片（可能会被平台压缩等）'),
      Schema.const('raw').description('返回API的原始json数据（不是人用的）'),
    ]).role('radio').default('text'),
  }).description('返回设置'),
  Schema.object({
    debugLogging: Schema.boolean().default(false).description('日志调试模式'),
  }).description('调试设置'),
]);

interface TaskInfo {
  taskId: string;
  selfId: string;
  platform: string;
  channelId: string;
  startTime: number;
  keyIndex: number;
  result?: TaskResult;
}

export function apply(ctx: Context, config: Config) {
  ctx.i18n.define("zh-CN", {
    commands: {
      '放大图片': {
        description: '放大图片',
        messages: {
          'waitprompt': '请在 {0} 秒内发送图片',
          'invalidimage': '未检测到有效的图片，请重新发送。',
          'submit-failed': '提交失败：{0}',
          'unknown-error': '未知错误',
          'task-submitted': '已经提交任务咯~ 任务ID为：{0}'
        }
      },
      '查询任务状态': {
        description: '查询任务状态',
        messages: {
          'query-no-taskid': '请提供至少一个任务ID。',
          'query-not-found': '未找到对应的任务，请检查任务ID是否正确或稍后重试。',
          'task-result-link': '任务ID：{0}，放大后的图片链接：{1}',
          'task-status': '任务ID：{0}，状态：{1}'
        }
      },
    }
  });

  function logInfo(message: string) {
    if (config.debugLogging) {
      ctx.logger.info(message);
    }
  }

  const client = new BigJpgClient(ctx, config, logInfo);
  const taskQueue = new Set<TaskInfo>();
  let disposed = false;
  let polling = false;

  async function pollTaskStatus() {
    const now = Date.now();
    const groups = new Map<number, TaskInfo[]>();
    const pending: TaskInfo[] = [];
    for (const task of taskQueue) {
      // 间隔设为 10 分钟时，也应至少尝试一次查询。
      if (now - task.startTime >= 600000 + config.auto_query_time * 1000) {
        taskQueue.delete(task);
        continue;
      }
      pending.push(task);
      if (task.result) continue;
      if (!groups.has(task.keyIndex)) groups.set(task.keyIndex, []);
      groups.get(task.keyIndex).push(task);
    }
    for (const [index, tasks] of groups) {
      if (disposed) return;
      const results = await client.query(tasks.map(task => task.taskId), index);
      for (const task of tasks) {
        const result = results[task.taskId];
        if (result && ['success', 'failed', 'error', 'fail'].includes(result.status)) task.result = result;
      }
    }

    // 已有结果的任务仅重试投递，不重复请求图片服务。
    for (const task of pending) {
      if (disposed) return;
      if (!task.result) continue;
      const bot = Object.values(ctx.bots).find(b => b.platform === task.platform && (b.selfId === task.selfId || b.user?.id === task.selfId));
      if (bot?.status !== Universal.Status.ONLINE) continue;
      try {
        let message: string | h;
        if (config.query_response_mode === 'raw') message = JSON.stringify(task.result, null, 2);
        else if (task.result.status !== 'success') message = '图片放大任务失败，任务 ID 为 ' + task.taskId;
        else if (config.query_response_mode === 'image') message = h.image(task.result.url);
        else message = '放大后的图片链接：' + task.result.url;
        const ids = await bot.sendMessage(task.channelId, message);
        if (ids.length) taskQueue.delete(task);
      } catch (error) {
        if (!disposed) logInfo('发送任务结果失败，稍后重试。' + String(error));
      }
    }
  }

  if (config.auto_query) ctx.setInterval(async () => {
    if (polling || disposed || !taskQueue.size) return;
    polling = true;
    try {
      await pollTaskStatus();
    } catch (error) {
      if (!disposed) ctx.logger.warn('轮询放大任务失败', error);
    } finally {
      polling = false;
    }
  }, config.auto_query_time * 1000);

  ctx.on('dispose', () => {
    disposed = true;
    client.dispose();
    taskQueue.clear();
  });

  // 定义 koishi 指令
  ctx.command('bigjpg', '图片放大相关指令') // 父级指令
  ctx.command('bigjpg/放大图片')
    .option('style', '-s <style:string> 指定放大风格。参数有 art, photo 分别表示 卡通插画, 照片', {
      fallback: config.bigjpg_style,
    })
    .option('noise', '-n <noise:string> 指定降噪程度。参数有 -1, 0, 1, 2, 3 分别表示降噪程度 无, 低, 中, 高, 最高', {
      fallback: config.bigjpg_noise,
    })
    .option('x2', '-x <x2:string> 指定放大倍数。参数有 1, 2, 3, 4 分别表示 2x, 4x, 8x, 16x', {
      fallback: config.bigjpg_x2,
    })
    .action(async ({ session, options }) => {
      // 检测输入的图片内容
      let src = (h.select(session.stripped.content, 'img').map(item => item.attrs.src)[0] ||
        h.select(session.quote?.content, "img").map((a) => a.attrs.src)[0] ||
        h.select(session.quote?.content, "mface").map((a) => a.attrs.url)[0]);

      if (!src) {
        const [msgId] = await session.send(session.text(".waitprompt", [config.waitTimeout]));
        const promptcontent = await session.prompt(config.waitTimeout * 1000);
        if (disposed) return;
        if (promptcontent !== undefined) {
          src = h.select(promptcontent, 'img')[0]?.attrs.src || h.select(promptcontent, 'mface')[0]?.attrs.url;
        }
        try {
          await session.bot.deleteMessage(session.channelId, msgId);
        } catch {
          ctx.logger.warn(`在频道 ${session.channelId} 尝试撤回消息ID ${msgId} 失败。`);
        }
      }

      const quote = h.quote(session.messageId);
      if (!src) {
        await session.send(`${quote}${session.text(".invalidimage")}`);
        return;
      }

      logInfo(`放大参数：风格：${options.style}，降噪程度：${options.noise}，放大倍数：${options.x2}`);

      const response = await client.submit(options.style, options.noise, options.x2, src);
      if (disposed) return;
      if ('taskId' in response) {
        if (config.auto_query) {
          taskQueue.add({
            keyIndex: response.keyIndex,
            taskId: response.taskId,
            selfId: session.selfId,
            platform: session.platform,
            channelId: session.channelId,
            startTime: Date.now()
          });
          logInfo(`任务 ${response.taskId} 已添加到后台轮询队列`);
        }
        const waitTip = config.wait_text_tip || session.text('.task-submitted', [response.taskId]);
        await session.send(config.wait_text_tip ? `${config.wait_text_tip}${response.taskId}` : waitTip);
      } else {
        return session.text('.submit-failed', [response.error || session.text('.unknown-error')]);
      }
    });

  // 查询任务状态指令
  ctx.command('bigjpg/查询任务状态 <taskIds...>')
    .action(async ({ session }, ...taskIds) => {
      if (taskIds.length === 0) {
        return session.text('.query-no-taskid');
      }
      const response = await client.query(taskIds);
      if (disposed) return;
      if (!response || Object.keys(response).length === 0) {
        return session.text('.query-not-found');
      }
      if (config.query_response_mode === 'raw') return JSON.stringify(response, null, 2);
      for (const taskId in response) {
        if (disposed) return;
        if (response[taskId].status === 'success') {
          const imageUrl = response[taskId].url;
          if (config.query_response_mode === 'text') {
            await session.send(session.text('.task-result-link', [taskId, imageUrl]));
          } else if (config.query_response_mode === 'image') {
            await session.send(h.image(imageUrl));
          }
        } else {
          await session.send(session.text('.task-status', [taskId, response[taskId].status]));
        }
      }
    });
}
