import { Context, Session } from "koishi";
import { Config } from "./config";
import { replacePlaceholders, logInfo, logError } from "./utils";
import { readImageSize } from "./canvas-source";

// QQ 官方按钮限制：最多 5 行，每行最多 10 个按钮
const MAX_KEYBOARD_ROWS = 5;
const MAX_KEYBOARD_COLUMNS = 10;

function clampPage(page: number, totalPages: number) {
  if (!Number.isFinite(page) || page < 1) return 1;
  return Math.min(Math.floor(page), totalPages);
}

function pickColumns(total: number) {
  if (total < 5) return 1;
  if (total <= 10) return 2;
  if (total <= 15) return 3;
  return Math.min(4, MAX_KEYBOARD_COLUMNS);
}

function chunk<T>(items: T[], size: number) {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    rows.push(items.slice(i, i + size));
  }
  return rows;
}

interface MarkdownMessage {
  msg_type: 2;
  msg_id?: string;
  markdown: { content?: string };
  keyboard: { content?: unknown };
}

interface MarkdownClient {
  sendMessage(channelId: string, data: MarkdownMessage): Promise<{ id?: string }>;
  sendPrivateMessage?(userId: string, data: MarkdownMessage): Promise<{ id?: string }>;
}

function createMarkdownMessage(session: Session) {
  const markdownMessage: MarkdownMessage = {
    msg_type: 2,
    markdown: {},
    keyboard: {},
  };

  if (session.messageId) {
    markdownMessage.msg_id = session.messageId;
  }

  return markdownMessage;
}

function getCommandLabel(rootCommandName: string, command: { name: string; displayName?: string }) {
  const fullName = String(command?.name || command?.displayName || "").trim();
  const root = String(rootCommandName || "").trim();
  if (!fullName) return "";
  if (root && fullName.startsWith(`${root}/`)) return fullName.slice(root.length + 1);
  return fullName.split("/").pop() || fullName;
}

function collectVisibleCommands(ctx: Context, session: Session, rootCommandName: string) {
  const rootCommand = ctx.$commander.get(rootCommandName, session);
  const children = Array.isArray(rootCommand?.children) ? rootCommand.children : [];
  const entries = new Set<string>();

  for (const command of children) {
    if (typeof command?.match === "function" && !command.match(session)) continue;
    const label = getCommandLabel(rootCommandName, command);
    if (!label) continue;
    entries.add(label);
  }

  return [...entries];
}

function buildKeyboardRows(ctx: Context, session: Session, rootCommandName: string, page: number) {
  const commands = collectVisibleCommands(ctx, session, rootCommandName);
  const columns = pickColumns(commands.length);
  // 需要翻页时保留一行给“上一页/下一页”，命令按钮最多占 4 行
  const fullPageSize = columns * MAX_KEYBOARD_ROWS;
  const pageSize = commands.length > fullPageSize
    ? columns * (MAX_KEYBOARD_ROWS - 1)
    : fullPageSize;
  const totalPages = Math.max(1, Math.ceil(commands.length / pageSize));
  const currentPage = clampPage(page, totalPages);
  const pageItems = commands.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const rows = chunk(pageItems, columns).map((row) => ({
    buttons: row.map(label => ({
      render_data: {
        label,
        style: 1,
      },
      action: {
        type: 2,
        permission: { type: 2 },
        data: `/${label}`,
        enter: true,
      },
    })),
  }));

  if (totalPages > 1) {
    const navButtons: typeof rows[number]["buttons"] = [];

    if (currentPage > 1) {
      navButtons.push({
        render_data: { label: "上一页", style: 2 },
        action: {
          type: 2,
          permission: { type: 2 },
          data: `/${rootCommandName} ${currentPage - 1}`,
          enter: true,
        },
      });
    }

    if (currentPage < totalPages) {
      navButtons.push({
        render_data: { label: "下一页", style: 2 },
        action: {
          type: 2,
          permission: { type: 2 },
          data: `/${rootCommandName} ${currentPage + 1}`,
          enter: true,
        },
      });
    }

    if (navButtons.length) rows.push({ buttons: navButtons });
  }

  return rows;
}

export function collectVisibleSubcommands(ctx: Context, session: Session, rootCommandName: string) {
  return collectVisibleCommands(ctx, session, rootCommandName);
}

export function command_list_markdown(ctx: Context, session: Session, config: Config, rootCommandName: string, page = 1) {
  const markdownMessage = createMarkdownMessage(session);
  markdownMessage.markdown = {
    content: config.nestedlist?.raw_markdown_button_content || "",
  };

  try {
    const rows = buildKeyboardRows(ctx, session, rootCommandName, Number(page) || 1);
    markdownMessage.keyboard = {
      content: { rows },
    };
  } catch (error) {
    logError(`解析列表 Markdown 出错: ${error}`);
    return null;
  }

  logInfo(config, `列表 Markdown 参数: ${JSON.stringify(markdownMessage, null, 2)}`);
  return markdownMessage;
}

export interface MarkdownImageSize {
  width: number;
  height: number;
}

export async function markdown(
  ctx: Context,
  session: Session,
  command: string,
  imageUrl: string,
  config: Config,
  localimage?: string,
  imageSize?: MarkdownImageSize,
) {
  const markdownMessage = createMarkdownMessage(session);

  let originalWidth: number;
  let originalHeight: number;
  const sizeMatch = typeof imageUrl === "string" ? imageUrl.match(/\?px=(\d+)x(\d+)$/) : null;

  if (imageSize?.width && imageSize?.height) {
    originalWidth = imageSize.width;
    originalHeight = imageSize.height;
  } else if (sizeMatch) {
    originalWidth = parseInt(sizeMatch[1], 10);
    originalHeight = parseInt(sizeMatch[2], 10);
  } else {
    const loadTarget = localimage || imageUrl;
    const size = await readImageSize(ctx, String(loadTarget));
    originalWidth = size.width;
    originalHeight = size.height;
  }

  try {
    const rawMarkdownContent = config.nested.raw_markdown_button_content;
    const rawMarkdownKeyboard = config.nested.raw_markdown_button_keyboard;

    const replacedMarkdownContent = replacePlaceholders(rawMarkdownContent, {
      session,
      config,
      img_pxpx: `img#${originalWidth}px #${originalHeight}px`,
      img_url: imageUrl,
      command,
    });

    const replacedMarkdownKeyboard = replacePlaceholders(rawMarkdownKeyboard, { session, config, command })
      .replace(/^[\s\S]*?"keyboard":\s*/, "")
      .replace(/\\n/g, "")
      .replace(/\\"/g, '"')
      .trim();

    const keyboard: unknown = JSON.parse(replacedMarkdownKeyboard);

    markdownMessage.markdown = {
      content: replacedMarkdownContent,
    };
    markdownMessage.keyboard = {
      content: keyboard,
    };
  } catch (error) {
    logError(`解析原生 Markdown 出错: ${error}`);
    return null;
  }

  logInfo(config, `Markdown 模板参数: ${JSON.stringify(markdownMessage, null, 2)}`);
  return markdownMessage;
}

export async function sendmarkdownMessage(
  ctx: Context,
  session: Session & { qq?: MarkdownClient; qqguild?: MarkdownClient },
  message: MarkdownMessage | null,
  config?: Config,
): Promise<string[]> {
  if (!message || !ctx.scope.isActive) return [];
  if (config) logInfo(config, "正在调用sendmarkdownMessage发送md");
  try {
    const { guild, user } = session.event;
    const { qq, qqguild, channelId } = session;
    // QQ 原生接口返回单条回执，统一转换成 Koishi 的消息编号列表。
    const receipt = guild?.id
      ? await (qq ?? qqguild)?.sendMessage(channelId, message)
      : user?.id ? await qq?.sendPrivateMessage?.(user.id, message) : undefined;
    return receipt?.id ? [receipt.id] : [];
  } catch (error) {
    logError(`发送 Markdown 消息时出错：${error}`);
    return [];
  }
}
