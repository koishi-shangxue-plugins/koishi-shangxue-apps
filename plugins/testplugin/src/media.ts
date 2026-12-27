import { Context, h, Logger, Command } from 'koishi';

export function registerMedia(ctx: Context, command: Command, logger: Logger) {
  command
    .subcommand('.删除线')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(h("s", "这是删除线文本"));
      return;
    });
  command
    .subcommand('.代码')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(h("code", "console.log('Hello World')"));
      return;
    });
  command
    .subcommand('.上标')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(h("sup", "2"));
      return;
    });
  command
    .subcommand('.下标')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(h("sub", "2"));
      return;
    });
  command
    .subcommand('.换行')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send([
        "第一行<br>",
        "第二行<br>",
        "第三行",
      ]);
      return;
    });

  command
    .subcommand('.段落')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send([
        h("p", "这是第一段"),
        h("p", "这是第二段")
      ]);
      return;
    });

  command
    .subcommand('.assets.视频')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(`正在处理中...`);
      const videourl = "file:///D:/Music/%E5%8D%95%E6%9B%B2%E5%BE%AA%E7%8E%AF/1601237804-1-16.mp4";
      const videoElement = `${h.video(videourl)}`;
      await session.send(`即将转换： ${videourl}`);
      const videoElement2 = await ctx.assets.transform(videoElement);
      await session.send(`${videoElement2}`);
      return;
    });

  command
    .subcommand('.assets.大视频')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(`正在处理中...`);
      const videourl = "file:///D:/Music/%E5%A4%9A%E5%B9%B8%E8%BF%90.mp4";
      const videoElement = `${h.video(videourl)}`;
      await session.send(`即将转换： ${videourl}`);
      const videoElement2 = await ctx.assets.transform(videoElement);
      await session.send(`${videoElement2}`);
      return;
    });


  command
    .subcommand('.assets.音频')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(`正在处理中...`);
      const audiourl = "file:///D:/Music/%E4%B8%8D%E5%86%8D%E6%9B%BC%E6%B3%A2.mp3";
      const audioElement = `${h.audio(audiourl)}`;
      await session.send(`即将转换： ${audiourl}`);
      const audioElement2 = await ctx.assets.transform(audioElement);
      await session.send(`${audioElement2}`);
      return;
    });
  command
    .subcommand('.assets.图片')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(`正在处理中...`);
      const audiourl = "file:///D:/Pictures/meme/2024-12-06-11-32-51-760.png";
      const audioElement = `${h.image(audiourl)}`;
      await session.send(`即将转换： ${audiourl}`);
      const audioElement2 = await ctx.assets.transform(audioElement);
      await session.send(`${audioElement2}`);
      return;
    });

  command
    .subcommand('.合并转发')
    .action(async ({ session }) => {

      if (!session) return;
      // 指定发送者 ID（改成你要测试的用户/机器人 ID）
      const authorId = '5546917';
      await session.send(`<message forward>` +
        h("message", { id: authorId }, [h.text("你好啊"), h.image("file:///D:/Pictures/%E7%B4%A0%E6%9D%90%E5%9B%BE%E7%89%87/%E5%A4%B4%E5%83%8F/3bc929916c8e45a53fb79dd77d3349cb.jpg")])
        + h("message", { id: authorId }, [h.text("第二条消息")])
        + h("message", { id: authorId }, [h.image("file:///D:/Pictures/%E7%B4%A0%E6%9D%90%E5%9B%BE%E7%89%87/%E5%A4%B4%E5%83%8F/3bc929916c8e45a53fb79dd77d3349cb.jpg")])
        + `</message>`);
      return;
    });

  command
    .subcommand('.合并转发测试')
    .action(async ({ session }) => {

      if (!session) return;
      const imageUrl = "file:///D:/Pictures/%E7%B4%A0%E6%9D%90%E5%9B%BE%E7%89%87/%E5%A4%B4%E5%83%8F/3bc929916c8e45a53fb79dd77d3349cb.jpg";
      const audioUrl = "file:///D:/Music/%E4%B8%8D%E5%86%8D%E6%9B%BC%E6%B3%A2.mp3";
      const videoUrl = "file:///D:/Music/%E5%8D%95%E6%9B%B2%E5%BE%AA%E7%8E%AF/1601237804-1-16.mp4";
      const fileUrl = "file:///D:/Music/%E5%8D%95%E6%9B%B2%E5%BE%AA%E7%8E%AF/1601237804-1-16.zip";

      await session.send(`<message forward>` +
        h("message", [h.text("文本消息")]) +
        h("message", [
          h.text("本地图片"),
          h.image(imageUrl, { name: "本地图片" }),
        ]) +
        h("message", [
          h.text("本地语音"),
          h.audio(audioUrl, { name: "本地语音" }),
        ]) +
        h("message", [
          h.text("本地视频"),
          h.video(videoUrl, { name: "本地视频" }),
        ]) +
        h("message", [
          h.text("本地压缩包"),
          h.file(fileUrl, { name: "合并转发测试压缩包" }),
        ]) +
        `</message>`);
      return;
    });

  command
    .subcommand('.音频')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(`正在处理中...`);
      await session.send(h.audio("file:///D:/Music/%E4%B8%8D%E5%86%8D%E6%9B%BC%E6%B3%A2.mp3"));
      return;
    });

  command
    .subcommand('.视频')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(`正在处理中...`);
      await session.send(h.video("file:///D:/Music/%E5%8D%95%E6%9B%B2%E5%BE%AA%E7%8E%AF/1601237804-1-16.mp4"));
      return;
    });

  command
    .subcommand('.文件')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(`正在处理中...`);
      await session.send(h.file("file:///D:/Music/%E5%8D%95%E6%9B%B2%E5%BE%AA%E7%8E%AF/1601237804-1-16.zip"));
      return;
    });

  command
    .subcommand('.文件名称')
    .action(async ({ session }) => {

      if (!session) return;
      const url = "file:///D:/Music/%E5%8D%95%E6%9B%B2%E5%BE%AA%E7%8E%AF/1601237804-1-16.zip";
      await session.send(`正在处理中...`);
      await session.send(h("file", {
        name: "特定的文件名称",
        url,
      }));
      return;
    });

  command
    .subcommand('.语音')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(h.audio("https://api.injahow.cn/meting/?type=url&id=2748727454"));
      return;
    });
  command
    .subcommand('.本地语音')
    .action(async ({ session }) => {

      if (!session) return;
      await session.send(h.audio("file:///D:/Music/%E4%B8%8D%E5%86%8D%E6%9B%BC%E6%B3%A2.mp3"));
      return;
    });
  command
    .subcommand('.回显')
    .action(async ({ session }) => {

      if (!session) return;
      const aaa = await session.send(`你好哦`);
      ctx.logger.info(aaa);

      return;
    });


  command
    .subcommand('.图文')
    .action(async ({ session }) => {

      if (!session) return;
      const aaa = h.image("file:///D:/Pictures/%E7%B4%A0%E6%9D%90%E5%9B%BE%E7%89%87/%E5%A4%B4%E5%83%8F/3bc929916c8e45a53fb79dd77d3349cb.jpg");
      const bbb = h.text("123" + "456" + "\n" + "789");

      await session.send([h.text("一串文字\n\n"), aaa, bbb]);
      return;
    });

  command
    .subcommand('.图片')
    .action(async ({ session }) => {

      if (!session) return;
      const aaa = h.image("file:///D:/Pictures/%E7%B4%A0%E6%9D%90%E5%9B%BE%E7%89%87/%E5%A4%B4%E5%83%8F/3bc929916c8e45a53fb79dd77d3349cb.jpg");
      ctx.logger.info(aaa);
      await session.send(aaa);
      return;
    });

  command
    .subcommand('.网络图片')
    .action(async ({ session }) => {

      if (!session) return;
      const aaa = h.image("https://koishi.chat/logo.png");
      ctx.logger.info(aaa);
      await session.send(aaa);
      return;
    });

  command
    .subcommand('.html视频')
    .action(async ({ session }) => {

      if (!session) return;
      const aaa = h("yunhu:html", `
        <video controls preload="metadata" style="max-width:100%;height:auto;">
  <source src="https://chat-video1.jwznb.com/9cdd0c79f8495e946c8ca7a3a77779ed.mp4" type="video/mp4" />
</video>
        `);
      await session.send(aaa);
      return;
    });

  command
    .subcommand('.html语音')
    .action(async ({ session }) => {

      if (!session) return;
      const aaa = h("yunhu:html", `
    <audio controls preload="metadata" style="max-width:100%;">
      <source src="https://m701.music.126.net/20260719153646/26d88c566e4ceeaee605513d41da3a02/jdymusic/obj/wo3DlMOGwrbDjj7DisKw/31051165276/3841/8a5d/244f/6383fbc8fc516e53fdaac969390dda46.mp3?vuutv=GpSMVKpcGALtdkJ1Ujg25q0ZTMQhwuFHtyQhZK29gXX/bFcs08e9ARdO3s/bjtYyHNc82FlejMzy6p/2Et2jNHYSWgYOeo/FDcYSbf25jwU=" type="audio/mpeg" />

  `);
      await session.send(aaa);
      return;
    });

  command
    .subcommand('.文本')
    .action(async ({ session }) => {

      if (!session) return;
      const aaa = h.text("123");
      ctx.logger.info(aaa);
      await session.send(aaa);
      return;
    })

    .action(async ({ session }) => {

      if (!session) return;
      const aaa = h.text("456");
      ctx.logger.info(aaa);
      await session.send(aaa);
      return;
    });

  command
    .subcommand('.消息 [type]')
    .action(async ({ session }, type) => {

      if (!session) return;
      if (type === "user") {
        const userId = session.userId;
        if (!userId) return;
        await session.bot.sendPrivateMessage(userId, "怎么了嘛");
      } else {
        const channelId = session.channelId;
        if (!channelId) return;
        await session.bot.sendMessage(channelId, "怎么了嘛");
      }
      return;
    });

  command
    .subcommand('.att [id]')
    .action(async ({ session }, id) => {

      if (!session) return;
      await session.send(h.at("679A51F1D4893"));
      return;
    });

  command
    .subcommand('.回显')
    .action(async ({ session }) => {

      if (!session) return;
      const aaa = await session.send(`你好哦`);
      ctx.logger.info(aaa);
      return;
    });

  command
    .subcommand('.禁言')
    .action(async ({ session }) => {
      // 只处理群聊场景
      if (!session?.guildId || !session.userId) {
        return '请先在群聊中使用';
      }

      try {
        await session.bot.muteGuildMember(session.guildId, session.userId, 30_000);
        return '已禁言 30 秒';
      } catch (error) {
        return `禁言失败：${error instanceof Error ? error.message : String(error)}`;
      }
    });
  command
    .subcommand('.at [...at]')
    .action(async ({ session }, ...at) => {

      if (!session) return;
      const userId = session.userId;
      if (!userId) return;
      const aaa = h.at(userId);
      ctx.logger.info(at);
      // content 可能为空，解析前提供空字符串兜底
      ctx.logger.info(h.parse(session.content ?? ''));
      ctx.logger.info(`${aaa}`);
      await session.send(aaa + "你好啊！我at你了");
      return;
    });

  command
    .subcommand('.emoji')
    .action(async ({ session }) => {

      if (!session) return;
      ctx.logger.info(session);
      await session.send("请发送emoji：");
      const aaa = await session.prompt(30 * 1000);
      await session.send(aaa);
      return;
    });

  // yunhu platform
  command
    .subcommand('这是直接发的指令')
    .action(async ({ session }) => {

      if (!session) return;
      ctx.logger.info(session);
      return 'Hello from 直接指令!';
    });

  command
    .subcommand('这是普通指令 [...args]')
    .action(async ({ session }, ...args) => {

      if (!session) return;
      ctx.logger.info('用户输入的参数为：', args);
      return 'Hello from 普通指令!';
    });

  command
    .subcommand('这是自定义输入指令 [jsoninput]')
    .action(async ({ session }, jsoninput) => {

      if (!session) return;
      ctx.logger.info('用户输入的json表单内容为：', jsoninput);
      return 'Hello from !';
    });

  // iirose API 测试指令
}
