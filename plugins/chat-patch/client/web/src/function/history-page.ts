export type CachedMessage = Record<string, unknown>
export interface HistoryCursor {
  time: number
  key: string
}

export interface HistoryPaging {
  initializing?: boolean
  // undefined 表示旧版时间分页或尚未请求，null 表示已读完。
  cursor?: HistoryCursor | null
  local?: { id: string; time: number } | null
}

export function localAnchor(message: CachedMessage) {
  return { id: String(message.message_id ?? ''), time: Number(message.time) }
}

export function historyTime(message: CachedMessage) {
  return Number(message.local_time ?? message.timestamp_ms ?? message.time_ms) || Number(message.time) * 1000 || 0
}

export function compareHistory(a: CachedMessage, b: CachedMessage) {
  const diff = historyTime(a) - historyTime(b)
  if (diff) return diff
  const left = String(a.historyKey ?? '')
  const right = String(b.historyKey ?? '')
  if (left !== right) return left < right ? -1 : 1
  const seqA = Number(a.message_seq ?? a.seq_id ?? a.seq ?? 0)
  const seqB = Number(b.message_seq ?? b.seq_id ?? b.seq ?? 0)
  return seqA - seqB || 0
}

// 独立推进两种历史来源，合并时优先保留页面上的实时消息。
export function mergeHistory(current: CachedMessage[], incoming: CachedMessage[]) {
  const merged = [...current]
  const seen = new Map<string, CachedMessage>()
  function mark(item: CachedMessage) {
    for (const id of [item.message_id, item.fake_message_id]) {
      if (id != null && id !== '') seen.set(String(id), item)
    }
  }
  for (const item of current) mark(item)
  for (const item of incoming) {
    const old = seen.get(String(item.message_id ?? '')) ?? seen.get(String(item.fake_message_id ?? ''))
    if (old) {
      if (item.historyKey && !old.historyKey) old.historyKey = item.historyKey
      continue
    }
    mark(item)
    merged.push(item)
  }
  return merged.sort(compareHistory)
}
