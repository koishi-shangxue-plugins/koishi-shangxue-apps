export function uniqueName(rawName: string, existingNames: string[]): string {
  const names = new Set(existingNames)
  if (!names.has(rawName)) return rawName
  const match = rawName.match(/^(.*?)(?:\s*\((\d+)\))?$/)
  const base = (match?.[1] || rawName).trimEnd()
  let index = Number(match?.[2] || 1) + 1
  while (names.has(`${base} (${index})`)) index++
  return `${base} (${index})`
}

export function defaultTermDates(): { startDate: string; endDate: string } {
  const now = new Date()
  const year = now.getFullYear()
  const month = now.getMonth() + 1
  if (month >= 9) {
    return { startDate: `${year}-09-01`, endDate: `${year + 1}-02-15` }
  }
  if (month <= 2) {
    return { startDate: `${year - 1}-09-01`, endDate: `${year}-02-15` }
  }
  if (month <= 6) {
    return { startDate: `${year}-03-01`, endDate: `${year}-06-30` }
  }
  return { startDate: `${year}-09-01`, endDate: `${year + 1}-02-15` }
}

export function dayOffsetLabel(offset: number): string {
  return ({
    '-1': '前一天',
    '0': '当天',
    '1': '后一天',
  } as Record<string, string>)[String(offset)] || '当天'
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
