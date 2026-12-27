// src/utils.ts

import { Context, Session } from 'koishi';
import { Config } from './config';

export async function updateUserCurrency(ctx: Context, uid: string, amount: number, currency: string) {
  const numericUserId = Number(uid);
  if (!Number.isSafeInteger(numericUserId) || numericUserId <= 0) throw new Error('内部用户编号无效');
  if (amount > 0) {
    await ctx.monetary.gain(numericUserId, amount, currency);
  } else if (amount < 0) {
    await ctx.monetary.cost(numericUserId, -amount, currency);
  }
}

export async function getUserCurrency(ctx: Context, uid: string, currency: string): Promise<number> {
  const numericUserId = Number(uid);
  if (!Number.isSafeInteger(numericUserId) || numericUserId <= 0) throw new Error('内部用户编号无效');
  const [data] = await ctx.database.get('monetary', {
    uid: numericUserId,
    currency,
  }, ['value']);
  return data ? data.value : 0;
}

export async function updateChannelId(ctx: Context, userId: string, newChannelId: string): Promise<string[]> {
  const [userRecord] = await ctx.database.get('impartpro', { userid: userId });
  if (!userRecord) {
    return [newChannelId];
  }
  const currentChannels = userRecord.channelId || [];
  if (!currentChannels.includes(newChannelId)) {
    currentChannels.push(newChannelId);
  }
  return currentChannels;
}

export async function isUserAllowed(ctx: Context, userId: string, channelId: string): Promise<boolean> {
  const specialUserId = `channel_${channelId}`;
  const [channelRecord] = await ctx.database.get('impartpro', { userid: specialUserId, channelId: { $el: channelId } });
  if (channelRecord && channelRecord.locked) {
    return false;
  }
  const [userRecord] = await ctx.database.get('impartpro', { userid: userId, channelId: { $el: channelId } });
  if (userRecord) {
    return !userRecord.locked;
  }
  return true;
}

export function checkPermission(session: Session, scope: string, allowedList: string[]): boolean {
  const roles = session.event.member?.roles ?? session.author?.roles ?? [];
  const ids = roles.map(role => String(role.id ?? role.name ?? role));
  const admin = ids.includes('admin') || ids.includes('owner');
  if (scope === 'all') return true;
  if (scope === 'owner') return ids.includes('owner');
  if (scope === 'admin' || scope === 'owner_admin') return admin;
  if (scope === 'onlybotowner') return allowedList.includes(session.userId);
  return scope === 'onlybotowner_admin_owner' && (admin || allowedList.includes(session.userId));
}

export function loggerinfo(ctx: Context, config: Config, message: string) {
  if (config.debugLogging) {
    ctx.logger.info(message);
  }
}

export async function getFontStyles(ctx: Context, config: Config) {
  let fontFaceStyle = '';
  let customFontFamily = '';
  if (config.useCustomFont) {
    const selectedFont = config.font || (ctx.glyph.getFontNames ? ctx.glyph.getFontNames()[0] : null);
    const fontDataUrl = selectedFont ? ctx.glyph.getFontDataUrl(selectedFont) : null;
    if (fontDataUrl) {
      fontFaceStyle = `
        @font-face {
          font-family: 'CustomFont';
          src: url('${fontDataUrl}');
        }
      `;
      customFontFamily = `'CustomFont', `;
    }
  }
  return { fontFaceStyle, customFontFamily };
}