import { createMessageHandlers } from './message'
import { createSystemHandlers } from './system'
import { createGroupHandlers } from './group'
import { createUserHandlers } from './user'
import { ActionHandler, OneBotHandlerConfig } from '../../types'
import { Context } from 'koishi'

export function createActionHandlers(ctx: Context, config?: OneBotHandlerConfig): Record<string, ActionHandler> {
  return {
    ...createMessageHandlers(ctx, config),
    ...createUserHandlers(ctx, config),
    ...createGroupHandlers(ctx, config),
    ...createSystemHandlers(ctx, config),
  }
}

export * from './message'
export * from './user'
export * from './group'
export * from './system'
