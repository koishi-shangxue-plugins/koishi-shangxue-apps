export function createMockContext(bots: any[] = []) {
  const tables: Record<string, any[]> = {
    onebot_identity: [],
    binding: [],
    bindingchannel: [],
    channel: [],
    channelprivate: [],
  }

  const matchesQuery = (row: any, query: Record<string, any>) => {
    for (const [k, v] of Object.entries(query || {})) {
      if (row[k] !== v) return false
    }
    return true
  }

  const database = {
    async get(table: string, query: Record<string, any> = {}) {
      const rows = tables[table] || []
      return rows.filter(row => matchesQuery(row, query))
    },
    async create(table: string, row: any) {
      if (table === 'onebot_identity' && tables[table].some(r => r.key === row.key || r.numeric === row.numeric)) {
        throw new Error('Unique key violation')
      }
      tables[table] ||= []
      tables[table].push(row)
      return row
    },
    async set(table: string, query: Record<string, any>, patch: Record<string, any>) {
      for (const row of tables[table] || []) {
        if (matchesQuery(row, query)) Object.assign(row, patch)
      }
    },
    async remove(table: string, query: Record<string, any>) {
      tables[table] = (tables[table] || []).filter(row => !matchesQuery(row, query))
    },
  }

  return {
    bots,
    database,
    tables,
    model: { extend() {} },
    on() {},
    middleware() {},
  } as any
}
