import { createMessageHandlers } from './message'
import { createSystemHandlers } from './system'
import { createGroupHandlers } from './group'
import { BotFinder } from '../../bot-finder'
import { createUserHandlers } from './user'
import { ActionHandler, OneBotHandlerConfig } from '../../types'
import { Context } from 'koishi'
import { createMessageHandlers as overflowMessages } from '../../overflow/handlers/message'
import { createGroupHandlers as overflowGroups } from '../../overflow/handlers/group'
import { createUserHandlers as overflowUsers } from '../../overflow/handlers/user'

export function createActionHandlers(ctx: Context, config?: OneBotHandlerConfig): Record<string, ActionHandler> {

  const sharedBotFinder = new BotFinder(ctx, config?.overflowMode === true)
  if (config?.overflowMode === true) {
    return {
      ...overflowMessages(ctx, config, sharedBotFinder),
      ...overflowUsers(ctx, config, sharedBotFinder),
      ...overflowGroups(ctx, config, sharedBotFinder),
      ...createSystemHandlers(ctx, config, sharedBotFinder),
    }
  }

  return {
    ...createMessageHandlers(ctx, config, sharedBotFinder),
    ...createUserHandlers(ctx, config, sharedBotFinder),
    ...createGroupHandlers(ctx, config, sharedBotFinder),
    ...createSystemHandlers(ctx, config, sharedBotFinder),
  }
}

export * from './message'
export * from './user'
export * from './group'
export * from './system'
