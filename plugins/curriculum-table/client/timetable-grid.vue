<template>
  <div class="ct-timetable-scroll" @wheel="handleSheetWheel">
    <div ref="sheet" class="ct-timetable">
      <div class="ct-grid-corner">时间</div>
      <div
        v-for="day in weekdays"
        :key="day.value"
        class="ct-day-head"
        :style="dayHeadStyle(day.value)"
      >
        {{ day.label }}
      </div>

      <template v-for="slot in timeSlots" :key="slot.index">
        <div class="ct-time-label" :style="timeLabelStyle(slot.index)">
          {{ minutesToTime(slot.startMinutes) }}
        </div>
        <button
          v-for="day in weekdays"
          v-show="!isCellCovered(day.value, slot.index)"
          :key="day.value"
          class="ct-slot"
          :class="{ selected: isPositionInRange({ weekday: day.value, slotIndex: slot.index }, selectedRange) }"
          :style="slotStyle(day.value, slot.index)"
          :data-weekday="day.value"
          :data-slot="slot.index"
          :aria-label="`${day.label} ${minutesToTime(slot.startMinutes)}`"
          @pointerdown="beginSlotPress($event, day.value, slot.index)"
          @pointerenter="handleSlotEnter(slot.index)"
          @dblclick="emit('create')"
          @contextmenu.prevent="emit('menu', $event, undefined, cellPositionFromPoint($event.clientX, $event.clientY))"
        ></button>
      </template>

      <button
        v-for="course in activeCourses"
        :key="course.id"
        class="ct-course"
        :class="{
          selected: selectedCourseId === course.id || (selectedRange && courseIntersectsRange(course, selectedRange)),
          dragging: draggingCourseId === course.id,
          'no-course': course.name === '无课程',
        }"
        :style="courseStyle(course)"
        @pointerdown="beginCoursePointer($event, course)"
        @dblclick.stop="emit('edit', course)"
        @contextmenu.prevent="emit('menu', $event, course)"
      >
        <strong>{{ course.name }}</strong>
        <span>{{ course.startTime }}-{{ course.endTime }}</span>
        <i
          class="ct-resize-handle"
          title="拖动调整结束时间"
          @pointerdown="beginResize($event, course)"
        ></i>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onDeactivated, ref } from 'vue'
import type { CurriculumCourseV2 } from './types'
import {
  clamp, courseIntersectsRange, courseToCellRange, isPositionInRange,
  minutesToTime, timeSlots, timeToMinutes, weekdays, type CellPosition, type CellRange,
} from './grid'

const props = defineProps<{
  activeCourses: CurriculumCourseV2[]
  selectedCourseId?: number
  selectedRange?: CellRange
}>()
const emit = defineEmits<{
  (event: 'flush' | 'finishSelection' | 'create'): void
  (event: 'startSelection', cell: CellPosition): void
  (event: 'extendSelection', slot: number): void
  (event: 'select' | 'save' | 'edit', course: CurriculumCourseV2): void
  (event: 'drag', active: boolean): void
  (event: 'menu', mouse: MouseEvent, course?: CurriculumCourseV2, cell?: CellPosition): void
  (event: 'longPress', x: number, y: number, course?: CurriculumCourseV2): void
}>()

const sheet = ref<HTMLElement>()
const rowHeight = 24
const headerHeight = 36
const cellSelecting = ref(false)
const draggingCourseId = ref<number>()

let slotPress:
  | {
    timer: number
    startX: number
    startY: number
  }
  | undefined
let coursePress:
  | {
    id: number
    startX: number
    startY: number
    dragging: boolean
    longPressed: boolean
    timer: number
    original: CurriculumCourseV2
  }
  | undefined
let resizeState:
  | {
    id: number
    startY: number
    endTime: string
  }
  | undefined

// 切换课表、切到推送页或卸载时，取消正在进行的手势。
function cancelGestures(): void {
  cancelSlotPress()
  cancelCoursePointer()
  cancelResize()
}

onDeactivated(cancelGestures)
onBeforeUnmount(cancelGestures)

function dayHeadStyle(weekday: number): Record<string, string> {
  return {
    gridColumn: String(weekday + 1),
    gridRow: '1',
  }
}

function timeLabelStyle(slotIndex: number): Record<string, string> {
  return {
    gridColumn: '1',
    gridRow: String(slotIndex + 2),
  }
}

function slotStyle(weekday: number, slotIndex: number): Record<string, string> {
  return {
    gridColumn: String(weekday + 1),
    gridRow: String(slotIndex + 2),
  }
}

function beginSlotPress(event: PointerEvent, weekday: number, slotIndex: number): void {
  if (event.button !== 0) return
  cancelGestures()
  emit('flush')
  cellSelecting.value = true
  emit('startSelection', { weekday, slotIndex })
  const stateValue = {
    timer: window.setTimeout(() => {
      if (!slotPress) return
      emit('longPress', event.clientX, event.clientY)
    }, 550),
    startX: event.clientX,
    startY: event.clientY,
  }
  slotPress = stateValue
  window.addEventListener('pointermove', handleSlotMove)
  window.addEventListener('pointerup', finishSlotPress)
  window.addEventListener('pointercancel', finishSlotPress)
}

function handleSlotMove(event: PointerEvent): void {
  if (!slotPress) return
  const distance = Math.hypot(event.clientX - slotPress.startX, event.clientY - slotPress.startY)
  if (distance <= 6) return
  if (slotPress) window.clearTimeout(slotPress.timer)
  const cell = cellPositionFromPoint(event.clientX, event.clientY)
  if (cell) emit('extendSelection', cell.slotIndex)
}

function cancelSlotPress(): void {
  if (slotPress) window.clearTimeout(slotPress.timer)
  slotPress = undefined
  cellSelecting.value = false
  window.removeEventListener('pointermove', handleSlotMove)
  window.removeEventListener('pointerup', finishSlotPress)
  window.removeEventListener('pointercancel', finishSlotPress)
}

function finishSlotPress(): void {
  cancelSlotPress()
  emit('finishSelection')
}

function handleSlotEnter(slotIndex: number): void {
  if (!cellSelecting.value) return
  emit('extendSelection', slotIndex)
}

function cellPositionFromPoint(clientX: number, clientY: number): CellPosition | undefined {
  const element = sheet.value
  if (!element) return undefined
  const rect = element.getBoundingClientRect()
  const dayHead = element.querySelector<HTMLElement>('.ct-day-head')
  if (!dayHead) return undefined
  const dayRect = dayHead.getBoundingClientRect()
  const weekday = Math.floor((clientX - dayRect.left) / dayRect.width) + 1
  const slotIndex = Math.floor((clientY - rect.top - headerHeight) / rowHeight)
  if (weekday < 1 || weekday > 7 || slotIndex < 0 || slotIndex >= timeSlots.length) {
    return undefined
  }
  return { weekday, slotIndex }
}

function beginCoursePointer(event: PointerEvent, course: CurriculumCourseV2): void {
  if (event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()
  cancelGestures()
  emit('flush')
  emit('select', course)
  const original = { ...course }
  const pointerState = {
    id: course.id,
    startX: event.clientX,
    startY: event.clientY,
    dragging: false,
    longPressed: false,
    timer: window.setTimeout(() => {
      if (!coursePress || coursePress.dragging) return
      coursePress.longPressed = true
      emit('longPress', coursePress.startX, coursePress.startY, course)
    }, 550),
    original,
  }
  coursePress = pointerState
  window.addEventListener('pointermove', handleCoursePointerMove)
  window.addEventListener('pointerup', finishCoursePointer)
  window.addEventListener('pointercancel', cancelCoursePointer)
}

function handleCoursePointerMove(event: PointerEvent): void {
  if (!coursePress) return
  const distance = Math.hypot(
    event.clientX - coursePress.startX,
    event.clientY - coursePress.startY,
  )
  if (!coursePress.dragging && distance > 8) {
    coursePress.dragging = true
    emit('drag', true)
    draggingCourseId.value = coursePress.id
    window.clearTimeout(coursePress.timer)
  }
  if (!coursePress.dragging) return
  event.preventDefault()
  updateDraggedCourse(coursePress.id, event.clientX, event.clientY)
}

function updateDraggedCourse(id: number, clientX: number, clientY: number): void {
  const course = props.activeCourses.find(item => item.id === id)
  if (!course) return
  const cell = cellPositionFromPoint(clientX, clientY)
  if (!cell) return
  const durationSlots = Math.max(
    1,
    Math.ceil((timeToMinutes(course.endTime) - timeToMinutes(course.startTime)) / 30),
  )
  const weekdaySpan = Math.max(1, (course.weekdayEnd || course.weekday) - course.weekday + 1)
  const weekdayStart = clamp(cell.weekday, 1, 8 - weekdaySpan)
  const slotStart = clamp(cell.slotIndex, 0, timeSlots.length - durationSlots)
  const candidateRange: CellRange = {
    weekdayStart,
    weekdayEnd: weekdayStart + weekdaySpan - 1,
    slotStart,
    slotEnd: slotStart + durationSlots - 1,
  }
  const hasConflict = props.activeCourses.some(item => (
    item.id !== id && courseIntersectsRange(item, candidateRange)
  ))
  if (hasConflict) return
  course.weekday = candidateRange.weekdayStart
  course.weekdayEnd = candidateRange.weekdayEnd
  course.startTime = minutesToTime(slotStart * 30)
  course.endTime = minutesToTime(Math.min((slotStart + durationSlots) * 30, 23 * 60 + 59))
}

function finishCoursePointer(): void {
  if (!coursePress) return
  const pointerState = coursePress
  window.clearTimeout(pointerState.timer)
  coursePress = undefined
  cleanupCourseListeners()
  draggingCourseId.value = undefined
  emit('drag', false)
  if (!pointerState.dragging) {
    if (!pointerState.longPressed) emit('edit', pointerState.original)
    return
  }
  const course = props.activeCourses.find(item => item.id === pointerState.id)
  if (course) emit('save', { ...course })
}

function cancelCoursePointer(): void {
  if (!coursePress) return
  const pointerState = coursePress
  window.clearTimeout(pointerState.timer)
  coursePress = undefined
  cleanupCourseListeners()
  draggingCourseId.value = undefined
  emit('drag', false)
  if (pointerState.dragging) {
    const course = props.activeCourses.find(item => item.id === pointerState.id)
    if (course) Object.assign(course, pointerState.original)
  }
}

function cleanupCourseListeners(): void {
  window.removeEventListener('pointermove', handleCoursePointerMove)
  window.removeEventListener('pointerup', finishCoursePointer)
  window.removeEventListener('pointercancel', cancelCoursePointer)
}

function beginResize(event: PointerEvent, course: CurriculumCourseV2): void {
  event.preventDefault()
  event.stopPropagation()
  cancelGestures()
  resizeState = {
    id: course.id,
    startY: event.clientY,
    endTime: course.endTime,
  }
  window.addEventListener('pointermove', handleResizeMove)
  window.addEventListener('pointerup', handleResizeEnd)
  window.addEventListener('pointercancel', cancelResize)
}

function handleResizeMove(event: PointerEvent): void {
  if (!resizeState) return
  const course = props.activeCourses.find(item => item.id === resizeState?.id)
  if (!course) return
  const deltaSlots = Math.round((event.clientY - resizeState.startY) / rowHeight)
  const minimum = timeToMinutes(course.startTime) + 30
  const end = clamp(timeToMinutes(resizeState.endTime) + deltaSlots * 30, minimum, 23 * 60 + 59)
  const candidate = { ...course, endTime: minutesToTime(end) }
  const hasConflict = props.activeCourses.some(item => (
    item.id !== course.id && courseIntersectsRange(item, courseToCellRange(candidate))
  ))
  if (hasConflict) return
  course.endTime = minutesToTime(end)
}

function handleResizeEnd(): void {
  stopResize(true)
}

function cancelResize(): void {
  stopResize(false)
}

function stopResize(save: boolean): void {
  window.removeEventListener('pointermove', handleResizeMove)
  window.removeEventListener('pointerup', handleResizeEnd)
  window.removeEventListener('pointercancel', cancelResize)
  if (!resizeState) return
  const course = props.activeCourses.find(item => item.id === resizeState?.id)
  if (!save && course) course.endTime = resizeState.endTime
  resizeState = undefined
  if (save && course) emit('save', { ...course })
}

function courseStyle(course: CurriculumCourseV2): Record<string, string> {
  const range = courseToCellRange(course)
  const stack = Math.min(3, Math.max(0, course.stackIndex || 0))
  return {
    gridColumn: `${range.weekdayStart + 1} / span ${range.weekdayEnd - range.weekdayStart + 1}`,
    gridRow: `${range.slotStart + 2} / span ${range.slotEnd - range.slotStart + 1}`,
    zIndex: String(2 + stack),
    transform: `translate(${stack * 3}px, ${stack * 3}px)`,
  }
}

// 课程范围只在数据变化时计算一次，避免每个单元格重复解析时刻。
const coveredSlots = computed(() => {
  const cells = new Set<number>()
  for (const course of props.activeCourses) {
    const range = courseToCellRange(course)
    for (let day = Math.max(1, range.weekdayStart); day <= Math.min(7, range.weekdayEnd); day++) {
      for (let slot = range.slotStart; slot <= range.slotEnd; slot++) {
        cells.add(day * timeSlots.length + slot)
      }
    }
  }
  return cells
})

function isCellCovered(weekday: number, slotIndex: number): boolean {
  return coveredSlots.value.has(weekday * timeSlots.length + slotIndex)
}

function handleSheetWheel(event: WheelEvent): void {
  if (!event.shiftKey || !(event.currentTarget instanceof HTMLElement)) return
  event.currentTarget.scrollLeft += event.deltaY
  event.preventDefault()
}
</script>

<style scoped>
.ct-timetable-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  background: var(--ct-panel);
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}

.ct-timetable-scroll::-webkit-scrollbar {
  width: 12px;
  height: 12px;
}

.ct-timetable-scroll::-webkit-scrollbar-track {
  background: #edf2f0;
}

.ct-timetable-scroll::-webkit-scrollbar-thumb {
  background: #a9bbb5;
  border: 2px solid #edf2f0;
  border-radius: 6px;
}

.ct-timetable {
  display: grid;
  grid-template-columns: 64px repeat(7, minmax(0, 1fr));
  grid-template-rows: 36px repeat(48, 24px);
  min-width: 603px;
  width: 100%;
  background: #fff;
}

.ct-grid-corner,
.ct-day-head {
  position: sticky;
  top: 0;
  z-index: 9;
  display: grid;
  place-items: center;
  color: var(--ct-text);
  background: rgba(255, 255, 255, 0.98);
  border-right: 1px solid var(--ct-border);
  border-bottom: 1px solid var(--ct-border);
  font-weight: 600;
}

.ct-grid-corner {
  left: 0;
  z-index: 12;
  color: var(--ct-muted);
  font-size: 11px;
}

.ct-time-label {
  position: sticky;
  left: 0;
  z-index: 7;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding-right: 7px;
  color: var(--ct-muted);
  background: #fafbfa;
  border-right: 1px solid var(--ct-border);
  border-bottom: 1px solid #edf1ef;
  font-size: 10px;
}

.ct-slot {
  position: relative;
  z-index: 1;
  min-width: 0;
  padding: 0;
  background: transparent;
  border: 0;
  border-right: 1px solid #edf1ef;
  border-bottom: 1px solid #edf1ef;
  cursor: cell;
  touch-action: pan-x pan-y;
  transition: background-color 0.12s ease, box-shadow 0.12s ease;
}

.ct-slot:hover {
  background: rgba(20, 122, 102, 0.14);
  box-shadow: inset 0 0 0 1px rgba(20, 122, 102, 0.32);
}

.ct-slot.selected {
  background: rgba(20, 122, 102, 0.2);
  box-shadow: inset 0 0 0 2px var(--ct-accent);
}

.ct-course {
  position: relative;
  z-index: 2;
  display: grid;
  align-content: start;
  gap: 2px;
  box-sizing: border-box;
  overflow: hidden;
  padding: 6px 7px 14px;
  color: var(--ct-text);
  text-align: left;
  background: #f7fbf9;
  border: 1px solid #b8d9cf;
  border-left: 4px solid var(--ct-accent);
  border-radius: 0;
  box-shadow: none;
  cursor: grab;
  touch-action: none;
}

.ct-course:hover,
.ct-course.selected {
  z-index: 5;
  border-color: var(--ct-accent);
  box-shadow: 0 5px 14px rgba(31, 55, 47, 0.2);
}

.ct-course.dragging {
  z-index: 10;
  opacity: 0.78;
  cursor: grabbing;
}

.ct-course.no-course {
  color: var(--ct-muted);
  background: #f1f4f3;
  border-color: #c8d1ce;
  border-left-color: #8e9d98;
}

.ct-course strong,
.ct-course span,
.ct-course small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ct-course span,
.ct-course small {
  color: var(--ct-muted);
  font-size: 11px;
}

.ct-resize-handle {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 10px;
  border-bottom: 3px solid var(--ct-accent);
  cursor: ns-resize;
}
</style>
