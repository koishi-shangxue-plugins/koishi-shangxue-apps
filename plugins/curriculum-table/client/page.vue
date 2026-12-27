<template>
  <div class="ct-page" :class="{ 'is-dragging': dragActive }">
    <header class="ct-topbar">
      <div class="ct-brand">
        <span class="ct-brand-mark">课</span>
        <div>
          <strong>课程表</strong>
          <span>{{ state.schedules.length }} 份课表 · {{ state.pushes.length }} 个推送</span>
        </div>
      </div>
      <nav class="ct-tabs">
        <button :class="{ active: view === 'schedule' }" @click="view = 'schedule'">课程表编辑</button>
        <button :class="{ active: view === 'push' }" @click="view = 'push'">推送设置</button>
      </nav>
      <div class="ct-status" :class="{ error: hasError }">{{ statusText }}</div>
    </header>

    <main class="ct-main">
      <section v-if="view === 'schedule'" class="ct-schedule-layout">
        <aside class="ct-list-pane">
          <div class="ct-pane-title">
            <span>课表列表</span>
            <button class="ct-icon-button" title="新建课表" @click="newSchedule">＋</button>
          </div>
          <div class="ct-schedule-list">
            <button
              v-for="schedule in state.schedules"
              :key="schedule.id"
              :class="{ active: schedule.id === selectedScheduleId, draft: schedule.id < 0 }"
              @click="selectSchedule(schedule.id)"
              @contextmenu.prevent="openScheduleMenu($event, schedule.id)"
            >
              <span class="ct-list-name">{{ schedule.name }}</span>
              <span>{{ schedule.channelId || '未设群组' }}</span>
              <span>{{ schedule.userId || '未设用户' }}</span>
              <small v-if="schedule.id < 0">未保存</small>
            </button>
            <div v-if="state.schedules.length === 0" class="ct-empty">暂无课表</div>
          </div>
        </aside>

        <section class="ct-editor">
          <div class="ct-meta-bar">
            <label>
              <span>课表名称</span>
              <input v-model="scheduleDraft.name" />
            </label>
            <label>
              <span>课表所属群组 ID <b class="ct-required">*</b></span>
              <input v-model="scheduleDraft.channelId" />
            </label>
            <label>
              <span>课表所属用户 ID <b class="ct-required">*</b></span>
              <input v-model="scheduleDraft.userId" />
            </label>
            <label>
              <span>本学期日期（开始）</span>
              <input v-model="scheduleDraft.termStartDate" type="date" />
            </label>
            <label>
              <span>本学期日期（结束）</span>
              <input v-model="scheduleDraft.termEndDate" type="date" />
            </label>
            <div class="ct-form-actions">
              <button class="primary" :disabled="busy" @click="saveSchedule">保存课表</button>
              <button v-if="scheduleDraft.id" class="danger" :disabled="busy" @click="deleteSchedule">删除</button>
            </div>
          </div>

          <div class="ct-guide">
            <span>单击或拖动选择单元格</span>
            <span>选中后直接在右侧编辑</span>
            <span>Ctrl+C / Ctrl+V 复制粘贴</span>
            <span>Ctrl+M 合并</span>
            <span>Delete 清空单元格</span>
            <span>Ctrl+S 保存</span>
          </div>

          <div class="ct-grid-toolbar">
            <strong>{{ selectedSchedule?.name || '课程编排' }}</strong>
            <span>{{ activeCourses.length }} 门课程</span>
            <span class="ct-active-slot">{{ selectionLabel }}</span>
            <button class="ct-small-button" title="合并选中单元格（Ctrl+M）" @click="mergeSelection">合并单元格</button>
          </div>

          <TimetableGrid
            :key="selectedScheduleId"
            :active-courses="activeCourses"
            :selected-course-id="selectedCourse?.id"
            :selected-range="selectedRange"
            @flush="flushEditor"
            @start-selection="beginSelection"
            @extend-selection="extendSelection"
            @finish-selection="syncEditorToSelection"
            @create="createCourseAtSelection"
            @edit="editCourse"
            @select="selectCourseRange"
            @drag="dragActive = $event"
            @menu="openContextMenu"
            @long-press="openContextMenuAt"
            @save="saveCourse"
          />
        </section>

        <aside class="ct-inspector">
          <div class="ct-pane-title">
            <span>{{ selectedCourse ? '编辑单元格' : '单元格编辑' }}</span>
          </div>
          <template v-if="selectedCourse">
            <div class="ct-cell-form" @input="markEditorDirty" @change="markEditorDirty">
              <label>
                <span>名称</span>
                <input v-model="selectedCourse.name" list="ct-course-names" placeholder="无课程" />
              </label>
              <label>
                <span>开始时间</span>
                <input v-model="selectedCourse.startTime" type="time" step="300" />
              </label>
              <label>
                <span>结束时间</span>
                <input v-model="selectedCourse.endTime" type="time" step="300" />
              </label>
            </div>
            <div class="ct-form-actions vertical">
              <button class="primary" :disabled="busy" @click="saveCourse(selectedCourse)">保存课程</button>
              <button class="danger" :disabled="busy" @click="clearSelection">清空单元格</button>
            </div>
          </template>
          <div v-else class="ct-cell-empty">
            <strong>{{ selectionLabel }}</strong>
            <span>当前单元格没有课程</span>
          </div>
        </aside>
      </section>

      <section v-else-if="view === 'push'" class="ct-push-layout">
        <aside class="ct-list-pane">
          <div class="ct-pane-title">
            <span>推送闹钟</span>
            <button class="ct-icon-button" title="新建推送" @click="newPush">＋</button>
          </div>
          <div class="ct-push-list">
            <button
              v-for="push in state.pushes"
              :key="push.id"
              :class="{ active: push.id === pushDraft.id, draft: push.id < 0 }"
              @click="selectPush(push)"
            >
              <span class="ct-led" :class="{ on: push.id > 0 && push.enabled }"></span>
              <span class="ct-push-time">{{ push.pushTime }}</span>
              <span class="ct-list-name">{{ push.name }}</span>
              <span>{{ push.channelId || '未设群组' }}</span>
              <small v-if="push.id < 0">未保存</small>
            </button>
            <div v-if="state.pushes.length === 0" class="ct-empty">暂无推送闹钟</div>
          </div>
        </aside>

        <section class="ct-push-form">
          <div class="ct-push-form-grid">
            <label class="ct-check ct-check-first">
              <input v-model="pushDraft.enabled" type="checkbox" />
              <span>启用推送</span>
            </label>
            <label>
              <span>名称</span>
              <input v-model="pushDraft.name" />
            </label>
            <label>
              <span>推送机器人</span>
              <select v-model="pushBotSelection" @change="applyPushBot">
                <option value="__manual__">手动填写</option>
                <option v-for="bot in state.bots" :key="bot.id" :value="bot.selfId">
                  {{ bot.name }} ({{ bot.platform }})
                </option>
              </select>
            </label>
            <template v-if="pushManualBot">
              <label>
                <span>机器人 ID</span>
                <input v-model="pushDraft.botId" />
              </label>
              <label>
                <span>平台名称</span>
                <input v-model="pushDraft.platform" />
              </label>
            </template>
            <label>
              <span>推送目标群组 ID <b class="ct-required">*</b></span>
              <input v-model="pushDraft.channelId" />
            </label>
            <label>
              <span>推送时间</span>
              <input v-model="pushDraft.pushTime" type="time" />
            </label>
            <label>
              <span>课表日期</span>
              <select v-model.number="pushDraft.dayOffset">
                <option :value="-1">前一天</option>
                <option :value="0">当天</option>
                <option :value="1">后一天</option>
              </select>
            </label>
            <label class="ct-check">
              <input v-model="pushDraft.sendWhenEmpty" type="checkbox" />
              <span>无课程也发送</span>
            </label>
          </div>

          <div class="ct-subsection">
            <div class="ct-subsection-title">
              <strong>触发星期</strong>
              <span>{{ pushDraft.weekdays.length ? `已选 ${pushDraft.weekdays.length} 天` : '每天' }}</span>
            </div>
            <div class="ct-chip-row">
              <button
                v-for="day in weekdays"
                :key="day.value"
                class="ct-chip"
                :class="{ active: pushDraft.weekdays.includes(day.value) }"
                @click="togglePushWeekday(day.value)"
              >
                {{ day.label }}
              </button>
            </div>
          </div>

          <div class="ct-form-actions">
            <button class="primary" :disabled="busy" @click="savePush">保存推送</button>
            <button v-if="pushDraft.id" class="danger" :disabled="busy" @click="deletePush">删除</button>
          </div>
        </section>

        <aside class="ct-push-preview">
          <div class="ct-pane-title"><span>推送摘要</span></div>
          <div class="ct-preview-time">{{ pushDraft.pushTime || '--:--' }}</div>
          <div class="ct-preview-line">{{ pushDraft.channelId || '未设群组' }}</div>
          <div class="ct-preview-line">{{ dayOffsetLabel(pushDraft.dayOffset) }}课表</div>
          <div class="ct-preview-line">图片课程表</div>
          <div class="ct-preview-line">{{ pushDraft.enabled ? '推送已启用' : '推送已停用' }}</div>
          <div v-if="pushDraft.lastPushAt" class="ct-preview-line muted">上次：{{ pushDraft.lastPushAt }}</div>
        </aside>
      </section>

      <section v-else class="ct-empty-view">暂无内容</section>
    </main>

    <div
      v-if="contextMenu"
      class="ct-context-menu"
      :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
      @pointerdown.stop
    >
      <button v-if="contextMenu.canMerge" @click="contextMerge">合并单元格</button>
      <button class="danger-text" @click="contextClear">清空单元格</button>
    </div>

    <div
      v-if="scheduleContextMenu"
      class="ct-context-menu"
      :style="{ left: `${scheduleContextMenu.x}px`, top: `${scheduleContextMenu.y}px` }"
      @pointerdown.stop
    >
      <button @click="cloneSchedule(scheduleContextMenu.scheduleId)">克隆课表</button>
    </div>

    <datalist id="ct-course-names">
      <option v-for="name in courseNameOptions" :key="name" :value="name"></option>
    </datalist>

    <div v-if="notice" class="ct-notice-mask" @click.self="notice = undefined">
      <div class="ct-notice" :class="{ error: notice.error }">
        <strong>{{ notice.error ? '无法继续' : '提示' }}</strong>
        <p>{{ notice.message }}</p>
        <button class="primary" @click="notice = undefined">知道了</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue'
import { send } from '@koishijs/client'
import type {
  CourseDraft,
  CurriculumCourseV2,
  CurriculumWebState,
} from './types'
import TimetableGrid from './timetable-grid.vue'
import { dayOffsetLabel, errorMessage } from './drafts'
import { useSchedule } from './use-schedule'
import { usePush } from './use-push'
import {
  clamp, courseIntersectsRange, courseToCellRange, isPositionInRange,
  minutesToTime, normalizeCellRange, rangesEqual, timeToMinutes, weekdayLabel, weekdays,
  type CellPosition, type CellRange,
} from './grid'

interface ContextMenuState {
  x: number
  y: number
  canMerge: boolean
}

interface NoticeState {
  message: string
  error: boolean
}

interface ScheduleContextMenuState {
  x: number
  y: number
  scheduleId: number
}

interface ClipboardCourse {
  name: string
  slotStart: number
  slotEnd: number
}

const view = ref<'schedule' | 'push'>('schedule')
const state = ref<CurriculumWebState>({
  schedules: [],
  courses: [],
  pushes: [],
  bots: [],
})

const selectedCourse = ref<CourseDraft>()
const selectionAnchor = ref<CellPosition>()
const selectionFocus = ref<CellPosition>()
const busy = ref(false)
const editorDirty = ref(false)
const statusText = ref('就绪')
const hasError = ref(false)
const notice = ref<NoticeState>()
const dragActive = ref(false)
const contextMenu = ref<ContextMenuState>()
const scheduleContextMenu = ref<ScheduleContextMenuState>()
const courseClipboard = ref<ClipboardCourse[]>([])

let tempId = -1

const {
  pushDraft, pushBotSelection, pushManualBot, selectPush, newPush,
  applyPushBot, togglePushWeekday, savePush, deletePush,
} = usePush(state, busy, nextTempId, loadState, setStatus)

const {
  selectedScheduleId, scheduleDraft, selectSchedule, newSchedule, cloneSchedule, saveSchedule, deleteSchedule,
} = useSchedule(state, selectedCourse, busy, nextTempId, loadState, setStatus, setDefaultSelection, closeContextMenu)

const selectedSchedule = computed(() => (
  state.value.schedules.find(schedule => schedule.id === selectedScheduleId.value)
))

const activeCourses = computed(() => (
  selectedScheduleId.value
    ? state.value.courses.filter(course => course.scheduleId === selectedScheduleId.value)
    : []
))

const courseNameOptions = computed(() => (
  [...new Set(activeCourses.value.map(course => course.name).filter(name => name && name !== '无课程'))]
))

const selectedRange = computed<CellRange | undefined>(() => (
  normalizeCellRange(selectionAnchor.value, selectionFocus.value)
))

const selectionLabel = computed(() => {
  const range = selectedRange.value
  if (!range) return '未选择单元格'
  const dayLabel = range.weekdayStart === range.weekdayEnd
    ? weekdayLabel(range.weekdayStart)
    : `${weekdayLabel(range.weekdayStart)}至${weekdayLabel(range.weekdayEnd)}`
  const start = minutesToTime(range.slotStart * 30)
  const end = minutesToTime(Math.min((range.slotEnd + 1) * 30, 23 * 60 + 59))
  return `${dayLabel} ${start}-${end}`
})

let disposed = false
let stateRequest = 0

function attachListeners(): void {
  window.addEventListener('keydown', handleKeyboardShortcut)
  window.addEventListener('pointerdown', handleGlobalPointerDown)
}

function detachListeners(): void {
  window.removeEventListener('keydown', handleKeyboardShortcut)
  window.removeEventListener('pointerdown', handleGlobalPointerDown)
  closeContextMenu()
}

onMounted(() => {
  attachListeners()
  void loadState()
})
onActivated(attachListeners)
onDeactivated(detachListeners)
onBeforeUnmount(() => {
  disposed = true
  detachListeners()
})


function handleGlobalPointerDown(event: PointerEvent): void {
  const target = event.target
  if (target instanceof HTMLElement && target.closest('.ct-context-menu')) return
  closeContextMenu()
}

async function loadState(): Promise<void> {
  if (disposed) return
  const request = ++stateRequest
  try {
    const nextState = await send('curriculum-table/state')
    if (disposed || request !== stateRequest) return
    const temporarySchedules = state.value.schedules.filter(schedule => schedule.id < 0)
    const temporaryPushes = state.value.pushes.filter(push => push.id < 0)
    state.value = {
      ...nextState,
      schedules: [...temporarySchedules, ...nextState.schedules],
      pushes: [...temporaryPushes, ...nextState.pushes],
    }
    const currentSchedule = state.value.schedules.find(schedule => (
      schedule.id === selectedScheduleId.value
    ))
    if (currentSchedule) selectSchedule(currentSchedule.id)
    else if (state.value.schedules[0]) selectSchedule(state.value.schedules[0].id)
    else newSchedule()

    const currentPush = state.value.pushes.find(push => push.id === pushDraft.value.id)
    if (currentPush) selectPush(currentPush)
    else if (state.value.pushes[0]) selectPush(state.value.pushes[0])
    else newPush()
  } catch (error) {
    if (disposed || request !== stateRequest) return
    setStatus(errorMessage(error), true)
  }
}

function createCourseDraft(scheduleId = selectedScheduleId.value || 0): CourseDraft {
  const range = selectedRange.value
  return {
    scheduleId,
    name: '',
    weekday: range?.weekdayStart || 1,
    weekdayEnd: range?.weekdayEnd || 1,
    startTime: minutesToTime(range?.slotStart !== undefined ? range.slotStart * 30 : 8 * 60),
    endTime: minutesToTime(
      range?.slotEnd !== undefined
        ? Math.min((range.slotEnd + 1) * 30, 23 * 60 + 59)
        : 9 * 60,
    ),
    stackIndex: 0,
  }
}

function beginSelection(cell: CellPosition): void {
  selectionAnchor.value = cell
  selectionFocus.value = cell
  selectedCourse.value = undefined
}

function extendSelection(slotIndex: number): void {
  if (selectionAnchor.value) selectionFocus.value = { weekday: selectionAnchor.value.weekday, slotIndex }
}

function openContextMenu(event: MouseEvent, course?: CurriculumCourseV2, cell?: CellPosition): void {
  flushEditor()
  if (course) {
    if (!courseIntersectsSelection(course)) selectCourseRange(course)
    syncEditorToSelection()
  } else {
    if (cell && !isPositionInRange(cell, selectedRange.value)) {
      selectionAnchor.value = cell
      selectionFocus.value = cell
    }
    syncEditorToSelection()
  }
  contextMenu.value = {
    x: Math.min(event.clientX, window.innerWidth - 180),
    y: Math.min(event.clientY, window.innerHeight - 210),
    canMerge: canMergeSelection(),
  }
}

function openContextMenuAt(clientX: number, clientY: number, course?: CurriculumCourseV2): void {
  flushEditor()
  if (course) {
    if (!courseIntersectsSelection(course)) selectCourseRange(course)
    syncEditorToSelection()
  } else {
    syncEditorToSelection()
  }
  contextMenu.value = {
    x: Math.min(clientX, window.innerWidth - 180),
    y: Math.min(clientY, window.innerHeight - 210),
    canMerge: canMergeSelection(),
  }
}

function canMergeSelection(): boolean {
  const range = selectedRange.value
  if (!range || (range.slotStart === range.slotEnd && range.weekdayStart === range.weekdayEnd)) {
    return false
  }
  return !activeCourses.value.some(course => rangesEqual(courseToCellRange(course), range))
}

function closeContextMenu(): void {
  contextMenu.value = undefined
  scheduleContextMenu.value = undefined
}

function openScheduleMenu(event: MouseEvent, scheduleId: number): void {
  contextMenu.value = undefined
  scheduleContextMenu.value = {
    x: Math.min(event.clientX, window.innerWidth - 180),
    y: Math.min(event.clientY, window.innerHeight - 80),
    scheduleId,
  }
}

function contextMerge(): void {
  void mergeSelection()
  closeContextMenu()
}

function contextClear(): void {
  closeContextMenu()
  void clearSelection()
}

function setDefaultSelection(): void {
  selectionAnchor.value = { weekday: 1, slotIndex: 16 }
  selectionFocus.value = { weekday: 1, slotIndex: 16 }
  syncEditorToSelection()
}

function syncEditorToSelection(): void {
  const range = selectedRange.value
  if (!range) {
    selectedCourse.value = undefined
    return
  }
  const exact = activeCourses.value.find(course => rangesEqual(courseToCellRange(course), range))
  selectedCourse.value = exact ? { ...exact } : createCourseDraft()
  editorDirty.value = false
}

function flushEditor(): void {
  if (!editorDirty.value || !selectedCourse.value) return
  const draft = { ...selectedCourse.value }
  editorDirty.value = false
  void saveCourse(draft, false)
}

function markEditorDirty(): void {
  editorDirty.value = true
}

function createCourseAtSelection(): void {
  if (!ensureSavedSchedule()) return
  if (!selectedRange.value) return
  syncEditorToSelection()
}

async function mergeSelection(): Promise<void> {
  if (!ensureSavedSchedule() || !selectedRange.value) return
  const range = selectedRange.value
  if (range.weekdayStart === range.weekdayEnd && range.slotStart === range.slotEnd) {
    setStatus('请先选择多个单元格', true)
    return
  }

  const intersecting = activeCourses.value
    .filter(course => courseIntersectsRange(course, range))
    .sort((a, b) => a.weekday - b.weekday || timeToMinutes(a.startTime) - timeToMinutes(b.startTime))
  const keep = intersecting[0]
  busy.value = true
  try {
    const removedIds = new Set<number>()
    for (const course of intersecting.slice(1)) {
      if (course.id > 0) {
        const result = await send('curriculum-table/course/delete', course.id)
        if (!result.success) throw new Error(result.message || '合并失败')
      }
      removedIds.add(course.id)
    }
    state.value.courses = state.value.courses.filter(course => !removedIds.has(course.id))
    const merged = keep
      ? {
        ...keep,
        weekday: range.weekdayStart,
        weekdayEnd: range.weekdayEnd,
        startTime: minutesToTime(range.slotStart * 30),
        endTime: minutesToTime(Math.min((range.slotEnd + 1) * 30, 23 * 60 + 59)),
      }
      : {
        ...createCourseDraft(),
        name: '无课程',
        weekday: range.weekdayStart,
        weekdayEnd: range.weekdayEnd,
        startTime: minutesToTime(range.slotStart * 30),
        endTime: minutesToTime(Math.min((range.slotEnd + 1) * 30, 23 * 60 + 59)),
      }
    selectedCourse.value = { ...merged }
    await saveCourse(merged)
    setStatus('单元格已合并')
  } catch (error) {
    setStatus(errorMessage(error), true)
  } finally {
    busy.value = false
  }
}

/** 删除与当前选区相交的课程单元格。 */
async function clearSelection(): Promise<void> {
  const range = selectedRange.value
  if (!range) return
  const courses = activeCourses.value.filter(course => (
    courseIntersectsRange(course, range)
  ))
  if (courses.length === 0) {
    selectedCourse.value = undefined
    setStatus('当前单元格没有课程')
    return
  }
  busy.value = true
  try {
    const removedIds = new Set<number>()
    for (const course of courses) {
      if (course.id > 0) {
        const result = await send('curriculum-table/course/delete', course.id)
        if (!result.success) throw new Error(result.message || '清除失败')
      }
      removedIds.add(course.id)
    }
    state.value.courses = state.value.courses.filter(course => !removedIds.has(course.id))
    syncEditorToSelection()
    setStatus('当前单元格已清空')
  } catch (error) {
    setStatus(errorMessage(error), true)
  } finally {
    busy.value = false
  }
}

function copySelection(): void {
  const range = selectedRange.value
  if (!range) return
  const courses = activeCourses.value
    .filter(course => {
      const courseRange = courseToCellRange(course)
      return courseRange.weekdayStart === range.weekdayStart
        && courseRange.slotStart >= range.slotStart
        && courseRange.slotEnd <= range.slotEnd
    })
    .sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime))
  if (courses.length === 0) {
    setStatus('当前选区没有可复制的课程', true)
    return
  }
  courseClipboard.value = courses.map(course => {
    const courseRange = courseToCellRange(course)
    return {
      name: course.name,
      slotStart: courseRange.slotStart - range.slotStart,
      slotEnd: courseRange.slotEnd - range.slotStart,
    }
  })
  setStatus(`已复制 ${courses.length} 个单元格`)
}

async function pasteClipboard(): Promise<void> {
  const range = selectedRange.value
  if (!range) return
  if (courseClipboard.value.length === 0) {
    setStatus('剪贴板中没有课程', true)
    return
  }
  for (const item of courseClipboard.value) {
    const slotStart = clamp(range.slotStart + item.slotStart, 0, 47)
    const slotEnd = clamp(range.slotStart + item.slotEnd, slotStart, 47)
    const stackIndex = Math.max(
      0,
      ...activeCourses.value
        .filter(course => {
          const courseRange = courseToCellRange(course)
          return courseRange.weekdayStart === range.weekdayStart
            && courseRange.slotStart <= slotEnd
            && courseRange.slotEnd >= slotStart
        })
        .map(course => course.stackIndex + 1),
    )
    const course: CourseDraft = {
      ...createCourseDraft(),
      name: item.name,
      weekday: range.weekdayStart,
      weekdayEnd: range.weekdayStart,
      startTime: minutesToTime(slotStart * 30),
      endTime: minutesToTime(Math.min((slotEnd + 1) * 30, 23 * 60 + 59)),
      stackIndex,
    }
    await saveCourse(course, false, true)
  }
  setStatus(`已粘贴 ${courseClipboard.value.length} 个单元格`)
}

/** 处理 Excel 风格的保存、合并和清除快捷键。 */
function handleKeyboardShortcut(event: KeyboardEvent): void {
  if (view.value !== 'schedule') return
  const modifier = event.ctrlKey || event.metaKey
  const target = event.target
  const editing = target instanceof HTMLInputElement
    || target instanceof HTMLTextAreaElement
    || target instanceof HTMLSelectElement
  if (modifier && event.key.toLowerCase() === 's') {
    event.preventDefault()
    void saveAll()
    return
  }
  if (modifier && (event.code === 'KeyM' || event.key.toLowerCase() === 'm')) {
    event.preventDefault()
    void mergeSelection()
    return
  }
  if (modifier && (event.code === 'KeyC' || event.key.toLowerCase() === 'c')) {
    if (editing) return
    event.preventDefault()
    copySelection()
    return
  }
  if (modifier && (event.code === 'KeyV' || event.key.toLowerCase() === 'v')) {
    if (editing) return
    event.preventDefault()
    void pasteClipboard()
    return
  }
  if (event.key !== 'Delete') return
  if (editing) return
  event.preventDefault()
  void clearSelection()
}

async function saveAll(): Promise<void> {
  if (selectedCourse.value) await saveCourse(selectedCourse.value)
  await saveSchedule()
}

function ensureSavedSchedule(): boolean {
  if (!selectedScheduleId.value) newSchedule()
  return Boolean(selectedScheduleId.value)
}

function editCourse(course: CurriculumCourseV2): void {
  selectCourseRange(course)
  selectedCourse.value = { ...course }
}

async function saveCourse(
  course: CourseDraft,
  updateEditor = true,
  allowOverlap = false,
): Promise<void> {
  if (!ensureSavedSchedule()) return
  if (!course.name.trim()) {
    busy.value = true
    try {
      if (course.id && course.id > 0) {
        const result = await send('curriculum-table/course/delete', course.id)
        if (!result.success) throw new Error(result.message || '保存失败')
      }
      if (course.id) state.value.courses = state.value.courses.filter(item => item.id !== course.id)
      editorDirty.value = false
      syncEditorToSelection()
      setStatus('当前单元格为空')
    } catch (error) {
      setStatus(errorMessage(error), true)
    } finally {
      busy.value = false
    }
    return
  }
  const targetRange = courseToCellRange(course)
  const hasConflict = !allowOverlap && activeCourses.value.some(item => (
    item.id !== course.id && courseIntersectsRange(item, targetRange)
  ))
  if (hasConflict) {
    setStatus('课程范围与已有单元格重叠，请先调整或删除重叠课程', true)
    return
  }
  if (selectedScheduleId.value && selectedScheduleId.value < 0) {
    const now = Date.now()
    const localCourse: CurriculumCourseV2 = {
      ...course,
      id: course.id && course.id < 0 ? course.id : nextTempId(),
      scheduleId: selectedScheduleId.value,
      weekdayEnd: course.weekday,
      createdAt: course.id ? Date.now() : now,
      updatedAt: now,
    }
    state.value.courses = [
      ...state.value.courses.filter(item => item.id !== localCourse.id),
      localCourse,
    ]
    editorDirty.value = false
    if (updateEditor) {
      selectedCourse.value = { ...localCourse }
      selectCourseRange(localCourse)
    }
    setStatus('课程已添加到未保存课表')
    return
  }
  busy.value = true
  try {
    const payload = {
      ...course,
      id: course.id && course.id > 0 ? course.id : undefined,
    }
    const result = await send('curriculum-table/course/save', payload)
    if (!result.success || !result.data) throw new Error(result.message || '保存失败')
    const savedCourse = { ...result.data }
    state.value.courses = [
      ...state.value.courses.filter(item => item.id !== savedCourse.id),
      savedCourse,
    ]
    editorDirty.value = false
    if (updateEditor) {
      selectedCourse.value = savedCourse
      selectCourseRange(savedCourse)
    }
    setStatus('课程已保存')
  } catch (error) {
    setStatus(errorMessage(error), true)
  } finally {
    busy.value = false
  }
}

function selectCourseRange(course: CurriculumCourseV2): void {
  const range = courseToCellRange(course)
  selectionAnchor.value = { weekday: range.weekdayStart, slotIndex: range.slotStart }
  selectionFocus.value = { weekday: range.weekdayEnd, slotIndex: range.slotEnd }
}

function courseIntersectsSelection(course: CurriculumCourseV2): boolean {
  const range = selectedRange.value
  return range ? courseIntersectsRange(course, range) : false
}

function setStatus(message: string, error = false): void {
  statusText.value = message
  hasError.value = error
  if (error) notice.value = { message, error }
}

function nextTempId(): number {
  return tempId--
}
</script>

<style scoped src="./page.css"></style>
