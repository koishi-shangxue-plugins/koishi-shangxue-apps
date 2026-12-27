import { LogType } from './base';
import { logger } from './message-runtime'
import { msgFunctions } from './message-actions'
import { noticeFunctions } from './message-events'

export { setLoginWaveTimer, clearLoginWaveTimer, resetRimtime } from './message-runtime'
export { normalizeMessagesForPreview, getMessageList, msgPreprocess } from './message-history'

export function dispatch(raw: string | { [k: string]: any }, echo?: string) {
    let msg: any;

    // 1) 如有需要先 parse
    if (typeof raw === 'string') {
        try {
            msg = JSON.parse(raw);
        } catch {
            if (!raw.includes('"meta_event_type":"heartbeat"')) {
                logger.add(LogType.WS, 'GET：' + raw);
            }
            return;
        }
    } else {
        msg = raw;
    }

    // 2) 決定 name/key
    const name = echo ? echo.split('_')[0] : msg.post_type === 'notice' ? msg.sub_type ?? msg.notice_type : msg.post_type;

    // 3) 安全調用 handler
    try {
        const fn = handlers[name];
        if (!fn) throw new Error(`No handler for "${name}"`);
        const metaArgs = echo ? echo.split('_') : undefined;
        fn(msg, metaArgs);
    } catch (e) {
        logger.error(e as Error, `跳转事件处理错误 - ${name}:\n${JSON.stringify(msg)}`);
    }
}

const handlers: Record<string, (payload: any, metaArgs?: string[]) => void> = {
    ...(Object.entries(msgFunctions).reduce((acc, [key, fn]) => ({
        ...acc,
        [key]: (payload: any, metaArgs?: string[]) => fn(key, payload, metaArgs)
    }), {})),
    ...(Object.entries(noticeFunctions).reduce((acc, [key, fn]) => ({
        ...acc,
        [key]: (payload: any) => fn(key, payload)
    }), {}))
};
