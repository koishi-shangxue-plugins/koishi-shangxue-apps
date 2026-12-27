import { ref, type Ref } from 'vue'
import { send } from '@koishijs/client'
import type { CourseDraft, CurriculumCourseV2, CurriculumScheduleV2, CurriculumWebState, ScheduleDraft } from './types'
import { defaultTermDates, errorMessage, uniqueName } from './drafts'

export function useSchedule(
  state: Ref<CurriculumWebState>,
  selectedCourse: Ref<CourseDraft | undefined>,
  busy: Ref<boolean>,
  nextTempId: () => number,
  loadState: () => Promise<void>,
  setStatus: (message: string, error?: boolean) => void,
  setDefaultSelection: () => void,
  closeContextMenu: () => void,
) {
  const selectedScheduleId = ref<number>()
  const scheduleDraft = ref<ScheduleDraft>(createScheduleDraft())

  function createScheduleDraft(schedule?: CurriculumScheduleV2): ScheduleDraft {
    if (schedule) return { ...schedule }
    const { startDate, endDate } = defaultTermDates()
    return {
      name: '新课程表',
      platform: '',
      botId: '',
      guildId: '',
      channelId: '',
      userId: '',
      username: '',
      userAvatar: '',
      termStartDate: startDate,
      termEndDate: endDate,
    }
  }

  function selectSchedule(id: number): void {
    const schedule = state.value.schedules.find(item => item.id === id)
    if (!schedule) return
    selectedScheduleId.value = id
    scheduleDraft.value = { ...schedule }
    selectedCourse.value = undefined
    setDefaultSelection()
  }

  function newSchedule(): void {
    const draft = createScheduleDraft()
    draft.name = uniqueName(draft.name, state.value.schedules.map(schedule => schedule.name))
    const id = nextTempId()
    const now = Date.now()
    const temporary: CurriculumScheduleV2 = {
      ...draft,
      id,
      createdAt: now,
      updatedAt: now,
    }
    state.value.schedules = [temporary, ...state.value.schedules]
    selectedScheduleId.value = id
    scheduleDraft.value = { ...draft, id }
    selectedCourse.value = undefined
    setDefaultSelection()
  }

  async function saveSchedule(): Promise<void> {
    if (!validateSchedule()) return
    busy.value = true
    const temporaryId = scheduleDraft.value.id
    try {
      const localCourses = temporaryId && temporaryId < 0
        ? state.value.courses.filter(course => course.scheduleId === temporaryId && course.id < 0)
        : []
      const payload = {
        ...scheduleDraft.value,
        id: temporaryId && temporaryId > 0 ? temporaryId : undefined,
      }
      const result = await send('curriculum-table/schedule/save', payload)
      if (!result.success || !result.data) throw new Error(result.message || '保存失败')
      const persistedCourses: CurriculumCourseV2[] = []
      for (const course of localCourses) {
        const courseResult = await send('curriculum-table/course/save', {
          ...course,
          id: undefined,
          scheduleId: result.data.id,
        })
        if (!courseResult.success || !courseResult.data) {
          throw new Error(courseResult.message || `保存课程“${course.name}”失败`)
        }
        persistedCourses.push(courseResult.data)
      }
      if (temporaryId && temporaryId < 0) {
        state.value.courses = [
          ...state.value.courses.filter(course => course.scheduleId !== temporaryId),
          ...persistedCourses,
        ]
        if (selectedCourse.value?.scheduleId === temporaryId) {
          const savedCourse = persistedCourses.find(course => (
            course.weekday === selectedCourse.value?.weekday
            && course.startTime === selectedCourse.value?.startTime
            && course.endTime === selectedCourse.value?.endTime
            && course.name === selectedCourse.value?.name
          ))
          if (savedCourse) selectedCourse.value = { ...savedCourse }
        }
      }
      state.value.schedules = state.value.schedules.map(schedule => (
        schedule.id === temporaryId ? result.data : schedule
      ))
      selectedScheduleId.value = result.data.id
      scheduleDraft.value = { ...result.data }
      const index = state.value.schedules.findIndex(schedule => schedule.id === result.data?.id)
      if (index >= 0) state.value.schedules[index] = result.data
      else state.value.schedules.push(result.data)
      setStatus('课表已保存')
    } catch (error) {
      setStatus(errorMessage(error), true)
    } finally {
      busy.value = false
    }
  }

  async function deleteSchedule(): Promise<void> {
    const id = scheduleDraft.value.id
    if (!id || !window.confirm('确定删除这份课表及其全部课程吗？')) return
    busy.value = true
    try {
      if (id < 0) {
        state.value.schedules = state.value.schedules.filter(schedule => schedule.id !== id)
        state.value.courses = state.value.courses.filter(course => course.scheduleId !== id)
      } else {
        const result = await send('curriculum-table/schedule/delete', id)
        if (!result.success) throw new Error(result.message || '删除失败')
      }
      selectedScheduleId.value = undefined
      await loadState()
      setStatus('课表已删除')
    } catch (error) {
      setStatus(errorMessage(error), true)
    } finally {
      busy.value = false
    }
  }

  function cloneSchedule(scheduleId: number): void {
    const source = state.value.schedules.find(schedule => schedule.id === scheduleId)
    if (!source) return
    const id = nextTempId()
    const now = Date.now()
    const name = uniqueName(
      `${source.name} (副本)`,
      state.value.schedules.map(schedule => schedule.name),
    )
    const clone: CurriculumScheduleV2 = {
      ...source,
      id,
      name,
      createdAt: now,
      updatedAt: now,
    }
    const courseClones = state.value.courses
      .filter(course => course.scheduleId === scheduleId)
      .map(course => ({
        ...course,
        id: nextTempId(),
        scheduleId: id,
        createdAt: now,
        updatedAt: now,
      }))
    state.value.schedules = [clone, ...state.value.schedules]
    state.value.courses = [...courseClones, ...state.value.courses]
    selectedScheduleId.value = id
    scheduleDraft.value = { ...clone }
    setDefaultSelection()
    closeContextMenu()
    setStatus('已克隆课表')
  }

  function validateSchedule(): boolean {
    if (!scheduleDraft.value.name.trim()) {
      setStatus('请填写课表名称', true)
      return false
    }
    if (!scheduleDraft.value.channelId.trim()) {
      setStatus('请填写群组 ID', true)
      return false
    }
    if (!scheduleDraft.value.userId.trim()) {
      setStatus('请填写用户 ID', true)
      return false
    }
    if (!scheduleDraft.value.termStartDate || !scheduleDraft.value.termEndDate) {
      setStatus('请选择本学期日期', true)
      return false
    }
    if (scheduleDraft.value.termEndDate < scheduleDraft.value.termStartDate) {
      setStatus('本学期结束日期不能早于开始日期', true)
      return false
    }
    return true
  }

  return {
    selectedScheduleId, scheduleDraft, selectSchedule, newSchedule, cloneSchedule, saveSchedule, deleteSchedule,
  }
}
