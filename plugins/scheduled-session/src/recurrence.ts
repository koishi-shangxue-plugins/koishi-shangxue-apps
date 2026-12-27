import type { ScheduleTask } from './config'

const duration = { sec: 1000, min: 60_000, hour: 3_600_000 }

function calendarDay(date: Date) {
  // 按本地日历计数，避免夏令时导致一天不满或超过 24 小时。
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000
}

function weekIndex(date: Date) {
  return (date.getDay() + 6) % 7
}

export function parseStart(task: ScheduleTask): Date {
  const value = String(task.scheduletime ?? '').trim().replace(/\//g, '-')
  const date = new Date(/^\d{4}-\d\d-\d\d$/.test(value) ? value + 'T00:00:00' : value)
  const parts = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(value)
  if (!parts) return new Date(NaN)
  const [, year, month, day] = parts.map(Number)
  if (month < 1 || month > 12 || day < 1 || day > new Date(year, month, 0).getDate()) {
    return new Date(NaN)
  }
  const workdays = task.every === 'weekday' ? 5 : task.every === 'saturday' ? 6 : 7
  const index = weekIndex(date)
  if (index >= workdays) date.setDate(date.getDate() + 7 - index)
  return date
}

// 始终从配置的起点推算，不以任务完成时间或上次截短的月末为起点。
export function nextOccurrence(task: ScheduleTask, start: Date, now: Date): number {
  const { every, cycletime = 1 } = task
  const first = start.getTime()
  if (every === 'once') return first
  if (!Number.isFinite(first) || !Number.isFinite(cycletime) || cycletime < 1) return NaN
  if (every === 'sec' || every === 'min' || every === 'hour') {
    const interval = Math.round(duration[every] * cycletime)
    const elapsed = Math.floor((now.getTime() - first) / interval)
    return first + Math.max(0, elapsed + 1) * interval
  }
  if (!Number.isSafeInteger(cycletime)) return NaN
  if (start > now) return first

  const days = calendarDay(now) - calendarDay(start)
  let periods: number
  let at: (n: number) => number
  switch (every) {
    case 'day':
    case 'week': {
      const step = cycletime * (every === 'week' ? 7 : 1)
      periods = Math.floor(days / step)
      at = n => new Date(first).setDate(start.getDate() + n * step)
      break
    }
    case 'weekday':
    case 'saturday': {
      const count = every === 'weekday' ? 5 : 6
      const offset = weekIndex(start)
      const position = days + offset
      // 整周直接跳过，休息日按最后一个工作日处理。
      const passed = Math.floor(position / 7) * count + Math.min(position % 7, count - 1) - offset
      periods = Math.floor(passed / cycletime)
      at = n => {
        const index = n * cycletime + offset
        const delta = Math.floor(index / count) * 7 + index % count - offset
        return new Date(first).setDate(start.getDate() + delta)
      }
      break
    }
    case 'month':
    case 'year': {
      const step = cycletime * (every === 'year' ? 12 : 1)
      const months = (now.getFullYear() - start.getFullYear()) * 12 + now.getMonth() - start.getMonth()
      periods = Math.floor(months / step)
      at = n => {
        const month = start.getMonth() + n * step
        const lastDay = new Date(start.getFullYear(), month + 1, 0).getDate()
        return new Date(first).setMonth(month, Math.min(start.getDate(), lastDay))
      }
      break
    }
    default:
      return NaN
  }
  const candidate = at(periods)
  return candidate > now.getTime() ? candidate : at(periods + 1)
}
