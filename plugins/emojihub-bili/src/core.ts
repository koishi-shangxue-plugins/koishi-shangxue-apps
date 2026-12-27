import { resourcesFor } from './resources';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import fs from "node:fs";
import path from "node:path";
import { type Context } from "koishi";
import { Config } from "./config";
import { logError, logInfoformat, getAllFiles, getVirtualFilename, logger } from "./utils";
import { isHttpUrl, resolveLocalPath } from "./path";
import { getLocalImageProxyUrl } from "./media-proxy";

export interface ImageResult {
  imageUrl: string | null;
  isLocal: boolean;
  imageName?: string;
  imageTime?: Date;
  imageSize?: number;
  imagePath?: string;
}

function isImageFile(filePath: string) {
  const lower = filePath.toLowerCase();
  return lower.endsWith(".jpg") || lower.endsWith(".png") || lower.endsWith(".gif") || lower.endsWith(".bmp") || lower.endsWith(".webp");
}

function isAbsoluteLikePath(input: string) {
  return path.isAbsolute(input) || path.win32.isAbsolute(input) || path.posix.isAbsolute(input);
}

function toLocalImageUrl(ctx: Context, localPath: string): string | null {
  return getLocalImageProxyUrl(ctx, localPath);
}

export async function getImageAsBase64(imagePath: string) {
  try {
    const filePath = resolveLocalPath(imagePath) ?? imagePath;
    const imageBuffer = await fs.promises.readFile(filePath);
    return imageBuffer.toString("base64");
  } catch (error) {
    logger.error("Error converting image to base64:", error);
    return null;
  }
}

export async function determineImagePath(
  txtPath: string,
  config: Config,
  channelId: string | null,
  command: string,
  ctx: Context,
  local_picture_name: string[] | null = null,
): Promise<ImageResult> {
  const localPath = resolveLocalPath(txtPath);
  if (localPath) {
    try {
      const stats = await fs.promises.lstat(localPath);
      if (stats.isDirectory()) {
        return await getRandomImageFromFolder(localPath, config, channelId, command, ctx, local_picture_name);
      }
      if (stats.isFile()) {
        if (isImageFile(localPath)) {
          logInfoformat(config, channelId, command, `本地图片的绝对路径: ${txtPath}`);
          const imageUrl = toLocalImageUrl(ctx, localPath);
          if (!imageUrl) return { imageUrl: null, isLocal: false };
          return {
            imageUrl,
            isLocal: true,
            imageName: path.basename(localPath),
            imageTime: stats.mtime,
            imageSize: stats.size,
            imagePath: localPath,
          };
        }
        if (localPath.toLowerCase().endsWith(".txt")) {
          return await getRandomImageUrlFromFile(localPath, config, channelId, command, ctx);
        }
      }
    } catch {
      return { imageUrl: null, isLocal: false };
    }
  }

  if (isHttpUrl(txtPath)) {
    logInfoformat(config, channelId, command, `直接的图片链接 ${txtPath}`);
    return { imageUrl: txtPath, isLocal: false };
  }

  const allValidPaths = getAllValidPaths(config);
  if (allValidPaths.length === 0) {
    return { imageUrl: null, isLocal: false };
  }

  const pickedPath = allValidPaths[Math.floor(Math.random() * allValidPaths.length)];
  const pickedLocalPath = resolveLocalPath(pickedPath);
  if (!pickedLocalPath) return { imageUrl: null, isLocal: false };

  try {
    const stats = await fs.promises.lstat(pickedLocalPath);
    if (stats.isDirectory()) {
      return await getRandomImageFromFolder(pickedLocalPath, config, channelId, command, ctx, local_picture_name);
    }
    if (stats.isFile()) {
      if (isImageFile(pickedLocalPath)) {
        logInfoformat(config, channelId, command, `随机选择的本地图片路径: ${pickedPath}`);
        const imageUrl = toLocalImageUrl(ctx, pickedLocalPath);
        if (!imageUrl) return { imageUrl: null, isLocal: false };
        return {
          imageUrl,
          isLocal: true,
          imageName: path.basename(pickedLocalPath),
          imageTime: stats.mtime,
          imageSize: stats.size,
          imagePath: pickedLocalPath,
        };
      }
      if (pickedLocalPath.toLowerCase().endsWith(".txt")) {
        return await getRandomImageUrlFromFile(pickedLocalPath, config, channelId, command, ctx);
      }
    }
  } catch {
    return { imageUrl: null, isLocal: false };
  }

  return { imageUrl: null, isLocal: false };
}

export function getRandomEmojiHubCommand(config: Config) {
  const commands = config.MoreEmojiHubList.map((emoji) => emoji.command);
  if (commands.length > 0) {
    return commands[Math.floor(Math.random() * commands.length)];
  }
  return null;
}

function getAllValidPaths(config: Config): string[] {
  return config.MoreEmojiHubList.filter((emoji) => {
    const sourceUrl = emoji.source_url;
    return isAbsoluteLikePath(sourceUrl) || isHttpUrl(sourceUrl) || sourceUrl.startsWith("file:");
  }).map((emoji) => emoji.source_url);
}

async function getRandomImageFromFolder(
  folderPath: string,
  config: Config,
  channelId: string | null,
  command: string,
  ctx: Context,
  local_picture_name: string[] | null,
): Promise<ImageResult> {
  const recursive = config.searchSubfolders ?? true;
  let files = await resourcesFor(ctx).read(folderPath, recursive, signal =>
    getAllFiles(folderPath, recursive, isImageFile, signal));

  if (files.length === 0) {
    logError("文件夹中未找到有效图片文件（jpg,png,gif,webp,bmp）");
    return { imageUrl: null, isLocal: false };
  }

  if (local_picture_name?.length > 0) {
    const keywords = local_picture_name.map(keyword => keyword.toLowerCase());
    files = files.filter((file) => {
      let filenameToMatch: string;
      if (config.searchSubfoldersWithfilename && config.searchSubfolders) {
        filenameToMatch = getVirtualFilename(file, folderPath);
      } else {
        filenameToMatch = path.basename(file);
      }
      const filenameLower = filenameToMatch.toLowerCase();
      return keywords.every(keyword => filenameLower.includes(keyword));
    });
    if (files.length === 0) {
      logError(`未找到匹配关键词 "${local_picture_name.join(" ")}" 的图片文件`);
      return { imageUrl: null, isLocal: false };
    }
  }
  const imagePath = files[Math.floor(Math.random() * files.length)];
  logInfoformat(config, channelId, command, `使用文件夹 ${folderPath} \n发送本地图片为 ${imagePath}`);
  const stats = await fs.promises.stat(imagePath);
  const imageUrl = toLocalImageUrl(ctx, imagePath);
  if (!imageUrl) return { imageUrl: null, isLocal: false };
  return {
    imageUrl,
    isLocal: true,
    imageName: path.basename(imagePath),
    imageTime: stats.mtime,
    imageSize: stats.size,
    imagePath,
  };
}

export async function getRandomImageUrlFromFile(
  txtPath: string,
  config: Config,
  channelId: string | null,
  command: string,
  ctx: Context,
): Promise<ImageResult> {
  let urls: string[];
  let imageUrl: string;
  try {
    urls = await resourcesFor(ctx).read(txtPath, false, async signal => {
      const text = await fs.promises.readFile(txtPath, { encoding: 'utf8', signal });
      return text.split('\n').filter(url => url.trim() !== '');
    });
  } catch (error) {
    if (error instanceof Error && error.message === "ENOENT") {
      return { imageUrl: null, isLocal: false };
    }
    logError(error);
    return { imageUrl: null, isLocal: false };
  }

  if (urls.length === 0) {
    logError(`错误！无有效URL可用：${txtPath}`);
    return { imageUrl: null, isLocal: false };
  }

  const index = Math.floor(Math.random() * urls.length);
  let txtUrl = urls[index].trim();

  const extraPrefix = "https:";
  const bilibiliPrefix = "https://i0.hdslb.com/bfs/";
  if (txtUrl.startsWith(extraPrefix + bilibiliPrefix)) {
    txtUrl = txtUrl.replace(extraPrefix, "");
  }
  if (!txtUrl.startsWith("https://") && !txtUrl.startsWith("http://")) {
    txtUrl = bilibiliPrefix + txtUrl;
  }
  imageUrl = txtUrl.trim();

  if (config.LocalSendNetworkPicturesList && config.LocalSendNetworkPicturesList.length > 0) {
    const normalizedList = config.LocalSendNetworkPicturesList.split(/\n|,|，/).map((item) => item.trim().toLowerCase());
    const lowerCaseCommand = command.toLowerCase();
    if (normalizedList.includes(lowerCaseCommand)) {
      const resources = resourcesFor(ctx);
      try {
        const result = await resources.download(async signal => {
          const file = path.join(tmpdir(), 'emojihub-' + randomUUID() + '.png');
          try {
            await downloadImage(txtUrl, file, ctx, signal);
            const stats = await fs.promises.stat(file);
            signal.throwIfAborted();
            resources.track(file, config.deletePictime ?? 10);
            logInfoformat(config, channelId, command, `下载并发送本地图片: ${file}`);
            // 本地模板还依赖文件名、修改时间和大小。
            return {
              imageUrl: toLocalImageUrl(ctx, file),
              isLocal: true,
              imagePath: file,
              imageName: path.basename(file),
              imageTime: stats.mtime,
              imageSize: stats.size,
            };
          } catch (error) {
            await resources.remove(file);
            throw error;
          }
        });
        return result ?? { imageUrl: null, isLocal: false };
      } catch (downloadError) {
        if (resources.disposed) return { imageUrl: null, isLocal: false };
        logError(`图片下载失败：${downloadError}`);
        return { imageUrl: null, isLocal: false };
      }
    }
  }

  logInfoformat(config, channelId, command, `使用文件 ${txtPath} \n发送URL为:${imageUrl}`);
  return { imageUrl, isLocal: false };
}

export async function downloadImage(url: string, outputPath: string, ctx: Context, signal?: AbortSignal) {
  const response = await ctx.http.get(url, { responseType: "arraybuffer", timeout: 30000, signal });
  await fs.promises.writeFile(outputPath, Buffer.from(response), { signal });
  return outputPath;
}

export function listAllCommands(config: Config): string[] {
  const allCommands = config.MoreEmojiHubList.map((emoji) => emoji.command);
  if (allCommands.length === 0) {
    logError("未找到任何表情包指令。");
  }
  return allCommands;
}
