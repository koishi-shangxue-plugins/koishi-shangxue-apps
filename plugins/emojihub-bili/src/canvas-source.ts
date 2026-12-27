import type { CanvasImage } from './types';
import type { Context } from "koishi";
import { resolveLocalPath } from "./path";
import { getLocalImageProxyUrl } from "./media-proxy";

export async function loadCanvasImageSource(ctx: Context, source: string) {
  const localPath = resolveLocalPath(source);
  if (!localPath) {
    return ctx.canvas.loadImage(source);
  }

  const proxyUrl = getLocalImageProxyUrl(ctx, localPath);
  if (!proxyUrl) {
    throw new Error("local image proxy unavailable");
  }
  return ctx.canvas.loadImage(proxyUrl);
}

export async function readImageSize(ctx: Context, source: string) {
  const image: CanvasImage = await loadCanvasImageSource(ctx, source);
  try {
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) throw new Error('无法获取图片尺寸');
    return { width, height };
  } finally {
    await image.dispose();
  }
}
