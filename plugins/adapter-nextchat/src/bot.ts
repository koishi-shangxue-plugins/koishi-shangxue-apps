import { Bot, Context, Universal, h, Fragment } from 'koishi'
import type { Config, ChatCompletionRequest } from './types'
import { logInfo, loggerError } from './logger'
import { fragmentToString, estimateTokens, createStreamResponse } from './message'
import { } from '@koishijs/assets'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { Dialogues } from './dialogues'
import { randomUUID } from 'node:crypto'

export class NextChatBot extends Bot<Context, Config> {
  static inject = ['server', 'i18n', 'assets']
  private avatarDataUrl: string;

  private readonly dialogues: Dialogues
  private lifecycle = new AbortController()

  get signal() { return this.lifecycle.signal }

  constructor(ctx: Context, config: Config) {
    super(ctx, config, 'nextchat');
    this.dialogues = new Dialogues(ctx)
    this.selfId = config.selfId || 'nextchat';
    this.user.name = config.selfname || 'nextchat';

    // 读取本地头像文件并转换为 base64 data URL
    try {
      const avatarPath = join(__dirname, '..', 'templates', '153288546.png');
      const avatarBuffer = readFileSync(avatarPath);
      this.avatarDataUrl = `data:image/png;base64,${avatarBuffer.toString('base64')}`;
      this.user.avatar = this.avatarDataUrl;
    } catch (error) {
      loggerError(`[${this.selfId}] 读取头像文件失败:`, error);
      // 使用默认头像作为后备
      this.avatarDataUrl = 'https://avatars.githubusercontent.com/u/153288546';
      this.user.avatar = this.avatarDataUrl;
    }

    this.platform = 'nextchat';
  }

  async start() {
    if (this.signal.aborted) this.lifecycle = new AbortController()
    this.dialogues.start()
    await super.start()
    this.online()
    const globalBot = this.ctx.bots.find(b => b.platform === 'nextchat' && b.selfId === this.selfId)
    if (!globalBot) {
      loggerError(`[${this.selfId}] Bot未能注册！`)
    }
  }

  async stop() {
    this.dialogues.stop()
    this.lifecycle.abort()
    await super.stop()
  }

  // 处理 OpenAI 格式的聊天完成请求
  async handleChatCompletion(body: ChatCompletionRequest, authority: number, userId: string, username: string, allowedElements: string[]): Promise<any> {
    const { messages, stream = false, model = 'koishi' } = body;

    const users = messages.filter(m => m.role === 'user')
    const lastUserMessage = users[users.length - 1]
    if (!lastUserMessage) {
      loggerError(`[${this.selfId}] 未找到用户消息`);
      return this.createResponse('没有找到用户消息。', model, stream);
    }

    let userMessage: string;
    if (typeof lastUserMessage.content === 'string') {
      userMessage = lastUserMessage.content.trim();
    } else if (Array.isArray(lastUserMessage.content)) {
      // 处理数组格式的 content，构建一个 Koishi 元素数组
      const parts: string[] = [];
      for (const part of lastUserMessage.content) {
        if (part.type === 'text' && part.text) {
          // 只添加非空文本
          const trimmedText = part.text.trim();
          if (trimmedText) {
            parts.push(trimmedText);
          }
        } else if (part.type === 'image_url' && part.image_url) {
          parts.push(h('image', { url: part.image_url.url }).toString());
        }
      }
      // 用空格连接各部分，确保文本和图片元素之间有分隔
      userMessage = parts.join(' ');
    } else {
      userMessage = '';
    }
    const channelId = `private:${userId}`;

    // 检查是否匹配自动回复关键词
    const autoReplyKeywords = this.config.autoReplyKeywords || [];
    const autoReplyContent = this.config.autoReplyContent || '';

    if (autoReplyKeywords.length > 0) {
      for (const item of autoReplyKeywords) {
        if (userMessage.includes(item.keyword)) {
          logInfo(`[${this.selfId}] 检测到自动回复关键词: ${item.keyword}，返回固定内容`);
          return this.createResponse(autoReplyContent, model, stream);
        }
      }
    }

    const previous = users[users.length - 2]
    const reply = messages.slice(0, messages.lastIndexOf(lastUserMessage)).reverse().find(item => item.role === 'assistant')
    const session = this.createSession(userMessage, userId, username, channelId, authority)
    const text = await this.dialogues.request(session, JSON.stringify(lastUserMessage.content),
      JSON.stringify(previous?.content), typeof reply?.content === 'string' ? reply.content : undefined,
      allowedElements, current => this.dispatch(current))
    return this.createResponse(text, model, stream)
  }

  // 创建 session
  private createSession(content: string, userId: string, username: string, channelId: string, authority: number) {
    const session = this.session({
      type: 'message',
      subtype: 'private',
      platform: 'nextchat',
      selfId: this.selfId,
      timestamp: Date.now(),
      channel: {
        id: channelId,
        type: Universal.Channel.Type.DIRECT,
      },
      user: {
        id: userId,
        name: username,
      },
      message: {
        id: randomUUID(),
        content: content,
        elements: h.parse(content),
      },
    });

    session.content = content;
    session.channelId = channelId;
    session.isDirect = true;

    // 将权限等级附加到 session 的一个临时属性上
    Object.assign(session, { _authority: authority });

    return session;
  }

  // 创建响应对象
  private createResponse(content: string, model: string, stream: boolean) {
    if (stream) {
      return {
        __isStream: true,
        content,
        model
      }
    } else {
      return {
        id: 'chatcmpl-' + randomUUID(),
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{
          index: 0,
          message: {
            role: 'assistant',
            content,
          },
          finish_reason: 'stop',
        }],
        usage: {
          prompt_tokens: estimateTokens(content),
          completion_tokens: estimateTokens(content),
          total_tokens: estimateTokens(content) * 2,
        },
      }
    }
  }

  // 创建流式响应（委托给 message.ts）
  createStreamResponse(content: string, model: string): string {
    return createStreamResponse(content, model)
  }

  async sendMessage(channelId: string, content: Fragment, referrer?: unknown, options?: Universal.SendOptions): Promise<string[]> {
    const sent = await this.dialogues.send(channelId, options, allowed => fragmentToString(this, content, allowed))
    return sent ? [randomUUID()] : []
  }

  async sendPrivateMessage(userId: string, content: Fragment, guildId?: string, options?: Universal.SendOptions): Promise<string[]> {
    return this.sendMessage('private:' + userId, content, undefined, options)
  }

  async deleteMessage(channelId: string, messageId: string): Promise<void> { }

  async editMessage(channelId: string, messageId: string, content: Fragment): Promise<void> { }

  async getMessage(channelId: string, messageId: string): Promise<Universal.Message> {
    throw new Error('Not supported')
  }

  async getMessageList(channelId: string, next?: string): Promise<Universal.List<Universal.Message>> {
    return { data: [] }
  }

  async getChannel(channelId: string): Promise<Universal.Channel> {
    return {
      id: channelId,
      name: channelId,
      type: Universal.Channel.Type.TEXT,
    }
  }

  async getChannelList(guildId: string, next?: string): Promise<Universal.List<Universal.Channel>> {
    return { data: [] }
  }

  async getGuild(guildId: string): Promise<Universal.Guild> {
    return {
      id: guildId,
      name: guildId,
    }
  }

  async getGuildList(next?: string): Promise<Universal.List<Universal.Guild>> {
    return { data: [] }
  }

  async getGuildMember(guildId: string, userId: string): Promise<Universal.GuildMember> {
    return {
      user: {
        id: userId,
        name: userId,
      },
    }
  }

  async getGuildMemberList(guildId: string, next?: string): Promise<Universal.List<Universal.GuildMember>> {
    return { data: [] }
  }

  async kickGuildMember(guildId: string, userId: string): Promise<void> { }

  async muteGuildMember(guildId: string, userId: string, duration: number): Promise<void> { }

  async getUser(userId: string): Promise<Universal.User> {
    return {
      id: userId,
      name: userId,
      avatar: this.avatarDataUrl,
    }
  }

  async getFriendList(next?: string): Promise<Universal.List<Universal.User>> {
    return { data: [] }
  }
}