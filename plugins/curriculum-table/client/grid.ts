import type { CurriculumCourseV2 } from './types'

export const weekdays = [
  { value: 1, label: '周一' },
  { value: 2, label: '周二' },
  { value: 3, label: '周三' },
  { value: 4, label: '周四' },
  { value: 5, label: '周五' },
  { value: 6, label: '周六' },
  { value: 7, label: '周日' },
]
export const timeSlots = Array.from({ length: 48 }, (_, index) => ({
  index,
  startMinutes: index * 30,
}))

export interface CellPosition {
  weekday: number
  slotIndex: number
}

export interface CellRange {
  weekdayStart: number
  weekdayEnd: number
  slotStart: number
  slotEnd: number
}

export function isPositionInRange(position: CellPosition, range?: CellRange): boolean {
  if (!range) return false
  return position.weekday >= range.weekdayStart
    && position.weekday <= range.weekdayEnd
    && position.slotIndex >= range.slotStart
    && position.slotIndex <= range.slotEnd
}

export function courseToCellRange(course: Pick<CurriculumCourseV2, 'weekday' | 'weekdayEnd' | 'startTime' | 'endTime'>): CellRange {
  const slotStart = clamp(Math.floor(timeToMinutes(course.startTime) / 30), 0, 47)
  const slotEnd = clamp(Math.ceil(timeToMinutes(course.endTime) / 30) - 1, slotStart, 47)
  return {
    weekdayStart: course.weekday,
    weekdayEnd: Math.max(course.weekday, course.weekdayEnd || course.weekday),
    slotStart,
    slotEnd,
  }
}

export function courseIntersectsRange(course: CurriculumCourseV2, range: CellRange): boolean {
  const courseRange = courseToCellRange(course)
  return courseRange.weekdayStart <= range.weekdayEnd
    && courseRange.weekdayEnd >= range.weekdayStart
    && courseRange.slotStart <= range.slotEnd
    && courseRange.slotEnd >= range.slotStart
}

export function normalizeCellRange(
  anchor?: CellPosition,
  focus?: CellPosition,
): CellRange | undefined {
  if (!anchor || !focus) return undefined
  return {
    weekdayStart: anchor.weekday,
    weekdayEnd: anchor.weekday,
    slotStart: Math.min(anchor.slotIndex, focus.slotIndex),
    slotEnd: Math.max(anchor.slotIndex, focus.slotIndex),
  }
}

export function rangesEqual(left: CellRange, right: CellRange): boolean {
  return left.weekdayStart === right.weekdayStart
    && left.weekdayEnd === right.weekdayEnd
    && left.slotStart === right.slotStart
    && left.slotEnd === right.slotEnd
}

export function timeToMinutes(time: string): number {
  const [hour, minute] = time.split(':').map(Number)
  return hour * 60 + minute
}

export function minutesToTime(minutes: number): string {
  const value = Math.max(0, Math.min(23 * 60 + 59, snapMinutes(minutes)))
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`
}

export function snapMinutes(minutes: number): number {
  return Math.round(minutes / 5) * 5
}

export function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

export function weekdayLabel(weekday: number): string {
  return weekdays.find(day => day.value === weekday)?.label || ''
}
