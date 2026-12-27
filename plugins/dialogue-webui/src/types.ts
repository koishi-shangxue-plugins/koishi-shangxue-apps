export type FilterOperator =
  | 'equals'
  | 'notEquals'
  | 'contains'
  | 'notContains'
  | 'greaterThan'
  | 'lessThan'
  | 'greaterOrEqual'
  | 'lessOrEqual'
  | 'in'
  | 'notIn'
export type FilterField =
  | 'userId'
  | 'channelId'
  | 'guildId'
  | 'selfId'
  | 'platform'
  | 'isDirect'
  | 'authority'
  | 'nickname'
  | 'username'
  | 'roles'
export interface FilterCondition {
  field: FilterField
  operator: FilterOperator
  value: string | number | boolean
  connector?: 'and' | 'or'
}
export interface FilterGroup {
  connector?: 'and' | 'or'
  conditions: FilterCondition[]
}
export interface Dialogue {
  id: number
  question: string
  answer: string
  type: 'keyword' | 'regexp'
  filterGroups?: FilterGroup[]
  scope?: 'global' | 'group' | 'private'
  contextId?: string
}
