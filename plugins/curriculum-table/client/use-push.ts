import { ref, type Ref } from 'vue'
import { send } from '@koishijs/client'
import type { CurriculumPushV2, CurriculumWebState, PushDraft } from './types'
import { errorMessage, uniqueName } from './drafts'

const MANUAL_BOT = '__manual__'

export function usePush(
  state: Ref<CurriculumWebState>,
  busy: Ref<boolean>,
  nextTempId: () => number,
  loadState: () => Promise<void>,
  setStatus: (message: string, error?: boolean) => void,
) {
  const pushDraft = ref<PushDraft>(createPushDraft())
  const pushBotSelection = ref(MANUAL_BOT)
  const pushManualBot = ref(true)

  function createPushDraft(): PushDraft {
    const firstBot = state.value.bots[0]
    return {
      name: '课表推送',
      platform: firstBot?.platform || '',
      botId: firstBot?.selfId || '',
      guildId: '',
      channelId: '',
      weekdays: [1, 2, 3, 4, 5, 6, 7],
      dayOffset: 0,
      pushTime: '07:30',
      sendWhenEmpty: true,
      enabled: true,
    }
  }

  function selectPush(push: CurriculumPushV2): void {
    pushDraft.value = {
      ...push,
      weekdays: [...push.weekdays],
    }
    const bot = state.value.bots.find(item => item.selfId === push.botId)
    pushManualBot.value = !bot
    pushBotSelection.value = bot?.selfId || MANUAL_BOT
  }

  function newPush(): void {
    const draft = createPushDraft()
    draft.name = uniqueName(draft.name, state.value.pushes.map(push => push.name))
    const id = nextTempId()
    const now = Date.now()
    const temporary: CurriculumPushV2 = {
      ...draft,
      id,
      lastPushAt: '',
      createdAt: now,
      updatedAt: now,
    }
    state.value.pushes = [temporary, ...state.value.pushes]
    pushDraft.value = {
      ...draft,
      id,
      lastPushAt: '',
    }
    const bot = state.value.bots.find(item => item.selfId === draft.botId)
    pushManualBot.value = !bot
    pushBotSelection.value = bot?.selfId || MANUAL_BOT
  }

  function applyPushBot(): void {
    pushManualBot.value = pushBotSelection.value === MANUAL_BOT
    if (pushManualBot.value) {
      pushDraft.value.botId = ''
      pushDraft.value.platform = ''
      return
    }
    const bot = state.value.bots.find(item => item.selfId === pushBotSelection.value)
    if (bot) {
      pushDraft.value.botId = bot.selfId
      pushDraft.value.platform = bot.platform
    }
  }

  function togglePushWeekday(weekday: number): void {
    if (pushDraft.value.weekdays.includes(weekday)) {
      pushDraft.value.weekdays = pushDraft.value.weekdays.filter(day => day !== weekday)
    } else {
      pushDraft.value.weekdays = [...pushDraft.value.weekdays, weekday].sort()
    }
  }

  async function savePush(): Promise<void> {
    if (!pushDraft.value.channelId.trim()) {
      setStatus('请填写群组 ID', true)
      return
    }
    busy.value = true
    const temporaryId = pushDraft.value.id
    try {
      const payload = {
        ...pushDraft.value,
        id: temporaryId && temporaryId > 0 ? temporaryId : undefined,
      }
      const result = await send('curriculum-table/push/save', payload)
      if (!result.success || !result.data) throw new Error(result.message || '保存失败')
      state.value.pushes = state.value.pushes.map(push => (
        push.id === temporaryId ? result.data : push
      ))
      selectPush(result.data)
      await loadState()
      setStatus('推送设置已保存')
    } catch (error) {
      setStatus(errorMessage(error), true)
    } finally {
      busy.value = false
    }
  }

  async function deletePush(): Promise<void> {
    const id = pushDraft.value.id
    if (!id || !window.confirm('确定删除这个推送闹钟吗？')) return
    busy.value = true
    try {
      if (id < 0) {
        state.value.pushes = state.value.pushes.filter(push => push.id !== id)
      } else {
        const result = await send('curriculum-table/push/delete', id)
        if (!result.success) throw new Error(result.message || '删除失败')
      }
      await loadState()
      setStatus('推送设置已删除')
    } catch (error) {
      setStatus(errorMessage(error), true)
    } finally {
      busy.value = false
    }
  }

  return {
    pushDraft, pushBotSelection, pushManualBot, selectPush, newPush,
    applyPushBot, togglePushWeekday, savePush, deletePush,
  }
}
