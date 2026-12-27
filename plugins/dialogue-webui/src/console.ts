import type { Context } from 'koishi'
import type { Dialogue } from './types'
import type { DialogueStore } from './store'

declare module '@koishijs/plugin-console' {
  interface Events {
    'webdialogue/list'(): Promise<Dialogue[]>
    'webdialogue/create'(dialogue: Omit<Dialogue, 'id'> & Partial<Pick<Dialogue, 'id'>>): Promise<{ success: boolean; message?: string }>
    'webdialogue/update'(dialogue: Dialogue): Promise<{ success: boolean; message?: string }>
    'webdialogue/delete'(id: number): Promise<{ success: boolean; message?: string }>
  }
}

type Input = Omit<Dialogue, 'id'> & Partial<Pick<Dialogue, 'id'>>

function normalize<T extends Input>(input: T): T {
  const question = (input.question || '').trim()
  const answer = (input.answer || '').trim()
  const filterGroups = Array.isArray(input.filterGroups) ? input.filterGroups.slice(0, 1) : input.filterGroups
  return { ...input, question, answer, filterGroups }
}

export function registerConsoleEvents(ctx: Context, store: DialogueStore) {
  ctx.console.addListener('webdialogue/list', () => store.list())
  ctx.console.addListener('webdialogue/create', input =>
    store.edit(() => ctx.database.create('webdialogue', normalize(input))))
  ctx.console.addListener('webdialogue/update', input =>
    store.edit(() => ctx.database.upsert('webdialogue', [normalize(input)])))
  ctx.console.addListener('webdialogue/delete', id =>
    store.edit(() => ctx.database.remove('webdialogue', { id })))
}
