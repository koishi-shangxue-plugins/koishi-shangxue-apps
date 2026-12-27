import type { Session, User } from 'koishi'
import type { Dialogue, FilterCondition, FilterGroup, FilterOperator } from './types'

export async function checkFilterConditions(dialogue: Dialogue, session: Session): Promise<boolean> {
  if (dialogue.filterGroups && dialogue.filterGroups.length > 0) {
    let result = await checkFilterGroup(dialogue.filterGroups[0], session)
    for (let i = 1; i < dialogue.filterGroups.length; i++) {
      const group = dialogue.filterGroups[i]
      const groupResult = await checkFilterGroup(group, session)
      if (group.connector === 'or') {
        result = result || groupResult
      } else {
        result = result && groupResult
      }
    }
    return result
  }
  if (dialogue.scope) {
    if (dialogue.scope === 'global') return true
    if (session.isDirect && dialogue.scope === 'private') {
      return dialogue.contextId?.split(/,|，/).map(id => id.trim()).includes(session.userId) || false
    }
    if (session.channelId && dialogue.scope === 'group') {
      return dialogue.contextId?.split(/,|，/).map(id => id.trim()).includes(session.channelId) || false
    }
    return false
  }
  return true
}

async function checkFilterGroup(group: FilterGroup, session: Session): Promise<boolean> {
  if (group.conditions.length === 0) return true
  let result = await checkCondition(group.conditions[0], session)
  for (let i = 1; i < group.conditions.length; i++) {
    const condition = group.conditions[i]
    const conditionResult = await checkCondition(condition, session)
    if (condition.connector === 'or') {
      result = result || conditionResult
    } else {
      result = result && conditionResult
    }
  }
  return result
}

async function checkCondition(condition: FilterCondition, session: Session): Promise<boolean> {
  let fieldValue: unknown
  switch (condition.field) {
    case 'userId':
      fieldValue = session.userId
      break
    case 'channelId':
      fieldValue = session.channelId
      break
    case 'guildId':
      fieldValue = session.guildId
      break
    case 'selfId':
      fieldValue = session.selfId
      break
    case 'platform':
      fieldValue = session.platform
      break
    case 'isDirect':
      fieldValue = session.isDirect
      break
    case 'authority':
      try {
        await session.observeUser(['authority'] as Iterable<User.Field>)
        const user = session.user as unknown
        if (user && typeof user === 'object' && 'authority' in user) {
          const authority = (user as { authority?: unknown }).authority
          fieldValue = typeof authority === 'number' ? authority : Number(authority)
        } else {
          fieldValue = undefined
        }
      } catch (e) {
        fieldValue = undefined
      }
      break
    case 'nickname':
      try {
        await session.observeUser(['name'] as Iterable<User.Field>)
        const user = session.user as unknown
        if (user && typeof user === 'object' && 'name' in user) {
          const name = (user as { name?: unknown }).name
          fieldValue = typeof name === 'string' ? name : name == null ? undefined : String(name)
        } else {
          fieldValue = undefined
        }
      } catch (e) {
        fieldValue = undefined
      }
      break
    case 'username':
      fieldValue = session.username
      break
    case 'roles':
      fieldValue = session.event.member?.roles?.flatMap(role => {
        if (typeof role === 'string') return [role]
        return [role.id, role.name].filter(Boolean)
      })
      break
    default:
      return false
  }
  return compareValues(fieldValue, condition.operator, condition.value)
}

function compareValues(fieldValue: unknown, operator: FilterOperator, conditionValue: string | number | boolean): boolean {
  switch (operator) {
    case 'equals':
      if (typeof fieldValue === 'boolean') {
        const boolValue = String(conditionValue).toLowerCase() === 'true'
        return fieldValue === boolValue
      }
      return fieldValue == conditionValue
    case 'notEquals':
      if (typeof fieldValue === 'boolean') {
        const boolValue = String(conditionValue).toLowerCase() === 'true'
        return fieldValue !== boolValue
      }
      return fieldValue != conditionValue
    case 'contains':
      if (Array.isArray(fieldValue)) {
        return fieldValue.includes(conditionValue)
      }
      return String(fieldValue || '').includes(String(conditionValue))
    case 'notContains':
      if (Array.isArray(fieldValue)) {
        return !fieldValue.includes(conditionValue)
      }
      return !String(fieldValue || '').includes(String(conditionValue))
    case 'greaterThan':
      return Number(fieldValue) > Number(conditionValue)
    case 'lessThan':
      return Number(fieldValue) < Number(conditionValue)
    case 'greaterOrEqual':
      return Number(fieldValue) >= Number(conditionValue)
    case 'lessOrEqual':
      return Number(fieldValue) <= Number(conditionValue)
    case 'in':
      const inList = String(conditionValue).split(/[,，]/).map(v => v.trim()).filter(v => v)
      return inList.includes(String(fieldValue))
    case 'notIn':
      const notInList = String(conditionValue).split(/[,，]/).map(v => v.trim()).filter(v => v)
      return !notInList.includes(String(fieldValue))
    default:
      return false
  }
}
