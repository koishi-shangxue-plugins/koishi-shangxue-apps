export interface ForwardApi {
  getForwardMsg?(messageId: string): Promise<unknown>
  _request?(action: 'get_forward_msg', params: { id: string; message_id: string }): Promise<unknown>
}

function forwardNodes(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value.length ? value : undefined
  if (!value || typeof value !== 'object') return
  const result = value as Record<string, unknown>
  if (result.retcode != null && Number(result.retcode) !== 0) return
  for (const nodes of [result.messages, result.message, result.data]) {
    if (Array.isArray(nodes) && nodes.length) return nodes
  }
  if (result.data) return forwardNodes(result.data)
}

export async function getForwardNodes(api: ForwardApi, id: string): Promise<unknown[] | undefined> {
  if (api.getForwardMsg) {
    try {
      const nodes = forwardNodes(await api.getForwardMsg(id))
      if (nodes) return nodes
    } catch (error) {
      if (!api._request) throw error
    }
  }
  // 适配器默认只提取 messages，部分实现用 id 查询并返回 message 下的 node。
  if (api._request) {
    return forwardNodes(await api._request('get_forward_msg', { id, message_id: id }))
  }
}
