import type { Context, Session } from 'koishi';

type Undo = () => Promise<unknown>;
type Save = (undo: Undo) => void;

export function createSettlement(ctx: Context, report: (error: unknown) => void) {
  const purchasing = new Set<number>();
  const received = new Map<string, number>();
  let stopped = false;
  let pending = Promise.resolve();

  ctx.on('dispose', () => {
    stopped = true;
    received.clear();
    purchasing.clear();
    return pending;
  });

  // 仅在本实例内去重，平台消息编号按频道区分。
  function accept(session: Session, action: string) {
    if (stopped) return false;
    if (!session.messageId) return true;
    const key = JSON.stringify([action, session.sid, session.channelId, session.userId, session.messageId]);
    const now = Date.now();
    if (received.get(key) > now) return false;
    if (received.size >= 1024) received.delete(received.keys().next().value);
    received.set(key, now + 300000);
    return true;
  }

  async function purchase(session: Session<'id'>, prompt: () => Promise<string>) {
    const uid = session.user.id;
    if (!accept(session, 'purchase')) return;
    if (purchasing.has(uid)) return session.text('.purchase-pending');
    purchasing.add(uid);
    try {
      return await prompt();
    } catch (error) {
      report(error);
      return session.text('.settlement-failed');
    } finally {
      purchasing.delete(uid);
    }
  }

  // 只串行执行结算，用户输入与消息发送不占用队列。
  function run(session: Session, work: (save: Save) => Promise<string>) {
    const task = pending.then(async () => {
      if (stopped) return;
      const changes: Undo[] = [];
      try {
        return await work(undo => changes.push(undo));
      } catch (error) {
        report(error);
        let restored = true;
        for (const undo of changes.reverse()) {
          try {
            await undo();
          } catch (rollbackError) {
            restored = false;
            report(rollbackError);
          }
        }
        return session.text(restored ? '.settlement-failed' : '.rollback-failed');
      }
    });
    pending = task.then(() => {}, () => {});
    return task;
  }
  return { accept, purchase, run };
}

export type Settlement = ReturnType<typeof createSettlement>;
