import { h } from 'koishi'


export interface OneBotEvent {
  id: string
  time: number
  type: 'meta' | 'message' | 'notice' | 'request'
  detail_type: string
  sub_type: string
  self?: {
    platform: string
    user_id: string
  }
  [key: string]: any
}

export interface OneBotActionRequest {
  action: string
  params?: Record<string, any>
  echo?: string
  self?: {
    platform: string
    user_id: string
  }
}

export interface OneBotActionResponse {
  status: 'ok' | 'failed'
  retcode: number
  data?: any
  message?: string
  echo?: string
}

export interface OneBotEndpoint {
  id: string
  direction: 'forward' | 'reverse' | 'internal'
  transport: 'websocket' | 'internal'
  selfId?: string
  platform?: string
  appName?: string
}

export interface OneBotRequestContext {
  request: OneBotActionRequest
  client: ClientState
  endpoint: OneBotEndpoint
}

export interface OneBotActionContext extends OneBotRequestContext {
  action: string
  params: Record<string, any>
}

export type ActionNext = () => Promise<OneBotActionResponse>

export type ActionMiddleware = (
  context: OneBotActionContext,
  next: ActionNext,
) => Promise<OneBotActionResponse>

export interface RegisterActionOptions {
  override?: boolean
  source?: string
}

export interface OneBotActionDispatcher {
  dispatch(request: OneBotActionRequest, context: OneBotRequestContext): Promise<OneBotActionResponse>
  invoke(action: string, params?: Record<string, any>, context?: Partial<OneBotRequestContext>): Promise<any>
  registerAction(action: string, handler: ActionHandler, options?: RegisterActionOptions): () => void
  useAction(action: string | '*', middleware: ActionMiddleware): () => void
  register(action: string, handler: ActionHandler, options?: RegisterActionOptions): () => void
  use(action: string | '*', middleware: ActionMiddleware): () => void
  getActions(): string[]
}

export class OneBotActionError extends Error {
  constructor(
    message: string,
    public retcode = 1400,
    public data?: any,
  ) {
    super(message)
    this.name = 'OneBotActionError'
  }
}


export interface OneBotMessage {
  type: string
  data: Record<string, any>
}

export type QQTextImageLayout = 'markdown' | 'media' | 'original'

export interface OneBotHandlerConfig {
  overflowMode?: boolean
  selfId: string
  selfname?: string
  groupname?: string
  appName?: string
  autoPassiveReply?: boolean
  qqTextImageLayout?: QQTextImageLayout
  messageIdMapper?: import('./overflow/message-id-mapper').MessageIdMapper
  passiveReplyCache?: import('./overflow/passive-reply-cache').PassiveReplyCache
  entityCache?: import('./overflow/passive-reply-cache').EntityCache
}

export interface OneBotMessageEvent extends OneBotEvent {
  type: 'message'
  message_id: string
  user_id: string
  message: OneBotMessage[]
  alt_message: string
  sender: {
    user_id: string
    nickname: string
    card?: string
    role?: 'owner' | 'admin' | 'member'
  }
  group_id?: string
}


export interface OneBotNoticeEvent extends OneBotEvent {
  type: 'notice'
  user_id: string
  group_id?: string
  operator_id?: string
}


export interface OneBotRequestEvent extends OneBotEvent {
  type: 'request'
  user_id: string
  comment: string
  flag: string
  group_id?: string
}


export interface OneBotMetaEvent extends OneBotEvent {
  type: 'meta'
  meta_event_type: 'lifecycle' | 'heartbeat'
  status?: {
    online: boolean
    good: boolean
  }
  interval?: number
}


export interface ClientState {
  authorized: boolean
  platform?: string
  selfId?: string
  lastHeartbeat?: number
  lastMessageId?: string
}


export type ActionHandler = (
  params: any,
  clientState: ClientState,
  context?: OneBotRequestContext,
) => Promise<any>


export interface CQCode {
  type: string
  data: Record<string, any>
}


export interface UserInfo {
  group_id?: string | number
  user_id: string | number
  nickname: string
  sex?: 'male' | 'female' | 'unknown'
  age?: number
  card?: string
  area?: string
  level?: string
  role?: 'owner' | 'admin' | 'member'
  title?: string
  join_time?: number
  last_sent_time?: number
  unfriendly?: boolean
  card_changeable?: boolean
  shut_up_timestamp?: number
}


export interface GroupInfo {
  group_id: string | number
  group_name: string
  member_count?: number
  max_member_count?: number
}


export interface FriendInfo {
  user_id: string | number
  nickname: string
  remark: string
}


export interface VersionInfo {
  app_name: string
  app_version: string
  protocol_version: string
  [key: string]: any
}


export interface StatusInfo {
  online: boolean
  good: boolean
  [key: string]: any
}


export type MessageSegmentType =
  | 'text'
  | 'face'
  | 'image'
  | 'record'
  | 'video'
  | 'at'
  | 'rps'
  | 'dice'
  | 'shake'
  | 'poke'
  | 'anonymous'
  | 'share'
  | 'contact'
  | 'location'
  | 'music'
  | 'reply'
  | 'forward'
  | 'node'
  | 'xml'
  | 'json'


export interface ElementToSegmentMap {
  text: { text: string }
  at: { qq: string | 'all', name?: string }
  image: { file: string, type?: string, url?: string }
  audio: { file: string, url?: string }
  video: { file: string, url?: string }
  face: { id: string }
  reply: { id: string }
  [key: string]: Record<string, any>
}
