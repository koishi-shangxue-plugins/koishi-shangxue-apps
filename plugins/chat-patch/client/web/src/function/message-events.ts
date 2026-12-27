/*
 * @FileDescription: 消息处理模块
 * @Author: Stapxs
 * @Date:
 *      2022/11/1
 *      2022/12/7
 *      2024/9/2
 * @Version:
 *      1.0 - 初始版本
 *      2.0 - 重构为 ts 版本，修改 Vue3 相关变更
 *      3.0 - 优化更优雅的代码结构
 * @Description: 此模块用于拆分和保存/处理 bot 返回的各类信息，整个运行时数据也保存在这儿。
 */
import qed from '../assets/qed.txt?raw';
import app from '../main';
import Option from './option';
import { buildMsgList, getMsgData, getMsgRawTxt, updateBaseOnMsgList, sendMsgAppendInfo } from '../function/utils/msgUtil';
import { delay, randomNum } from '../function/utils/systemUtil';
import { reloadUsers } from '../function/utils/appUtil';
import { PopInfo, PopType, LogType } from './base';
import { isDebugMode } from './debug';
import { getCachedUserAvatar, loadGroupMembersFromCache } from './connect';
import { UserFriendElem, UserGroupElem, MsgItemElem } from './elements/information';
import { NotifyInfo } from './elements/system';
import { Notify } from './notify';
import { backend } from '../runtime/backend';
import { dbRevokeMessage, saveMessagesWithSideEffects } from './utils/localHistoryUtil';
import { refreshFavicon } from './favicon';
import { useAuthStore } from '../state/auth';
import { useContactStore } from '../state/contact';
import { useChatStore } from '../state/chat';
import { useConnectionStore } from '../state/connection';
import { useUIStore } from '../state/ui';
import { useSettingsStore } from '../state/settings';
import { normalizeSessionId, resolveIncomingSession, setSessionContact, upsertSessionContact } from './utils/sessionUtil';
import { popInfo, msgPath, getDataObject, getString, logger, heartbeat, clearMetaEventWatchdog, refreshMetaEventWatchdog, getHeartbeatIntervalSeconds, formatMessageData } from './message-runtime'
import { normalizeNewIncomingMessage, getMessageList } from './message-history'

// ==============================================================
export const noticeFunctions = {
    /**
     * 心跳包
     */
    meta_event: (_: string, msg: { [key: string]: any }) => {
        const connectionStore = useConnectionStore()
        if (heartbeat.first == -1) {
            heartbeat.first = 0
            connectionStore.heartbeatTime = 0
            clearMetaEventWatchdog()
            return
        }
        if (heartbeat.first == 0) {
            heartbeat.first = msg.time
            connectionStore.lastHeartbeatTime = msg.time
            clearMetaEventWatchdog()
            return
        }
        if (heartbeat.first != -1 && heartbeat.interval == -1) {
            // 计算心跳时间
            heartbeat.interval = getHeartbeatIntervalSeconds(msg)
        }
        // 记录心跳状态
        if (heartbeat.interval != -1) {
            connectionStore.heartbeatTime = heartbeat.interval
            connectionStore.oldHeartbeatTime = connectionStore.lastHeartbeatTime
            connectionStore.lastHeartbeatTime = msg.time
            refreshMetaEventWatchdog(heartbeat.interval)
        }
    },

    /**
     * 新消息
     */
    message_sent: newMsg,
    message: newMsg,

    /**
     * 请求
     */
    request: (_: string, msg: { [key: string]: any }) => {
        const contactStore = useContactStore()
        if (contactStore.systemNoticesList) {
            contactStore.systemNoticesList.push(msg)
        } else {
            contactStore.systemNoticesList = [msg]
        }
    },

    /**
     * 好友变动
     */
    friend: (_: string, msg: { [key: string]: any }) => {
        // 重新加载联系人列表
        reloadUsers()
        switch (msg.sub_type) {
            case 'increase': {
                // 添加系统通知
                new PopInfo().add(
                    PopType.INFO,
                    app.config.globalProperties.$t('添加好友 {name} 成功！', {
                        name: msg.nickname,
                    }),
                )
                break
            }
            case 'decrease': {
                if (isDebugMode()) {
                    // eslint-disable-next-line no-console
                    console.log(
                        '%c消失了一个好友：' +
                        msg.nickname +
                        '（' +
                        msg.user_id +
                        '）',
                        'color:red;',
                    )
                }
                break
            }
        }
    },

    /**
     * 消息撤回
     */
    group_recall: revokeMsg,
    friend_recall: revokeMsg,
    recall: revokeMsg,

    /**
     * 表情回应
     */
    group_msg_emoji_like: (_: string, msg: { [key: string]: any }) => {
        const chatStore = useChatStore()
        const msgId = msg.message_id
        const emojiList = msg.likes
        // 寻找消息
        chatStore.messageList.forEach((item, index) => {
            if (item.message_id === msgId) {
                chatStore.messageList[index].emoji_like = emojiList
            }
        })
    },

    /**
     * 群禁言
     */
    group_ban: (_: string, msg: { [key: string]: any }) => {
        const authStore = useAuthStore()
        const chatStore = useChatStore()
        const groupId = msg.group_id
        const userId = msg.user_id
        const status = msg.sub_type === 'ban' ? true : false
        const duration = msg.duration ?? 0 // 秒

        // 如果是自己，更新禁言时间
        if (
            userId == authStore.loginInfo.uin &&
            groupId == chatStore.chatInfo.show.id
        ) {
            if (status)
                chatStore.chatInfo.info.me_info.shut_up_timestamp =
                    (new Date().getTime() + duration * 1000) / 1000
            else chatStore.chatInfo.info.me_info.shut_up_timestamp = 0
        }

        // 只有在当前群才会显示
        if (groupId == chatStore.chatInfo.show.id)
            chatStore.messageList.push(msg)
    },

    /**
     * 踢人
     */
    kick: (_: string, msg: { [key: string]: any }) => {
        const chatStore = useChatStore()
        const groupId = msg.group_id
        if (groupId == chatStore.chatInfo.show.id) {
            // 稍微等一下再刷新成员列表
            delay(1000).then(() => {
                void loadGroupMembersFromCache(String(chatStore.chatInfo.show.id))
                return delay(1000)
            }).then(() => {
                void loadGroupMembersFromCache(String(chatStore.chatInfo.show.id))
            })
        }
    },

    /**
     * 戳一戳
     */
    poke: (_: string, msg: { [key: string]: any }) => {
        const { $t } = app.config.globalProperties
        const authStore = useAuthStore()
        const chatStore = useChatStore()

        const groupId = msg.group_id
        const userIds = [msg.user_id, msg.target_id]
        const info = msg.raw_info

        // 如果的当前打开的会话
        if (groupId == chatStore.chatInfo.show.id) {
            let str = ''
            const userInfo = [] as { txt: string; isMe: boolean }[]
            // 用户列表
            userIds.forEach((id) => {
                if (id == authStore.loginInfo.uin) {
                    userInfo.push({
                        txt: $t('你'),
                        isMe: true,
                    })
                } else {
                    // 到群成员列表中去找这个人
                    const user = chatStore.chatInfo.info.group_members.find(
                        (item) => {
                            return item.user_id == id
                        },
                    )
                    if (user)
                        userInfo.push({
                            txt: `<span>${user.nickname}</span>`,
                            isMe: false,
                        })
                }
            })
            // 遍历内容段
            let getQQTimes = 0
            info.forEach((item: any) => {
                switch (item.type) {
                    case 'img':
                        str += `<img src="${backend.proxyUrl(item.src)}"/>`
                        break
                    case 'nor':
                        str += item.txt
                        break
                    case 'qq': {
                        str += userInfo[getQQTimes].txt
                        getQQTimes++
                    }
                }
            })
            // 插入系统消息
            msg.str = str
            msg.pokeMe = userInfo[1].isMe
            chatStore.messageList.push(msg)
        }
    },

    approve: (_: string, msg: { [key: string]: any }) => {
        const { $t } = app.config.globalProperties
        const chatStore = useChatStore()

        const groupId = msg.group_id
        const userId = msg.user_id

        // 如果的当前打开的会话
        if (groupId == chatStore.chatInfo.show.id) {
            // 刷新群成员列表
            void loadGroupMembersFromCache(String(groupId))
            // 获取到用户信息
            const user = chatStore.chatInfo.info.group_members.find(
                (item) => {
                    return item.user_id == userId
                },
            )
            // 插入入群通知
            if (user) {
                const str = $t('{name} 加入了群聊', {
                    name: user.nickname,
                })
                msg.str = str
                chatStore.messageList.push(msg)
            }
        }
    },

    input_status: (_: string, msg: { [key: string]: any }) => {
        const { $t } = app.config.globalProperties
        const chatStore = useChatStore()
        const sender = msg.user_id
        if (chatStore.chatInfo.show.id == sender) {
            // 使用客户端返回的具体状态文本
            if (msg.status_text) {
                chatStore.chatInfo.show.appendInfo = $t(msg.status_text)
                setTimeout(() => {
                    chatStore.chatInfo.show.appendInfo = undefined
                }, 10000)
            } else {
                // 对方停止输入时，会有一个空的 input_status 消息
                chatStore.chatInfo.show.appendInfo = undefined
            }
        }
    },
} as { [key: string]: (name: string, msg: { [key: string]: any }) => void }

function revokeMsg(_: string, msg: any) {
    const authStore = useAuthStore()
    const chatStore = useChatStore()
    // 清除通知
    const chatId = msg.notice_type.includes('group') ? msg.group_id : msg.user_id
    new Notify().closeAll(chatId)

    // 在本地 DB 中标记撤回
    const msgId = msg.message_id
    dbRevokeMessage(authStore.loginInfo.uin, String(msgId))

    // 寻找消息
    let msgGet = null as { [key: string]: any } | null
    for (const [index, msg] of chatStore.messageList.entries()) {
        if (msg.message_id === msgId) {
            msgGet = msg
        }
    }

    if (!msgGet) {
        logger.add(LogType.UI, '没有找到这条被撤回的消息')
        return
    }

    // 不删除消息，保留原文并标记为已撤回。
    msgGet.revoke = true
    msgGet.revoked = true
    msgGet.revokeTime = Date.now() / 1000
}

let qed_try_times = 0
function newMsg(_: string, data: any) {
    const { $t } = app.config.globalProperties
    const authStore = useAuthStore()
    const uiStore = useUIStore()
    const chatStore = useChatStore()
    const contactStore = useContactStore()
    const settingsStore = useSettingsStore()
    // 没有对频道的支持计划
    if (data.detail_type == 'guild') {
        return
    }
    // 消息基础信息：优先使用 Satori 转换层生成的 infoList，避免 OneBot pathMap 误解析。
    const rawInfo = getDataObject(data.infoList ?? data)
    const rawId = getString(rawInfo.group_id) ||
        getString(rawInfo.private_id) ||
        getString(data.group_id) ||
        getString(data.user_id) ||
        getString(getDataObject(data.channel).id)
    const loginId = String(authStore.loginInfo.uin ?? '')
    const showId = String(chatStore.chatInfo.show.id ?? '')
    const showChannelId = getString(chatStore.chatInfo.show.channel_id)
    const sender = getString(rawInfo.sender) ||
        getString(getDataObject(data.sender).user_id) ||
        getString(data.user_id)
    const senderObj = getDataObject(data.sender)
    const targetId = getString(rawInfo.target_id) || getString(data.target_id) || loginId
    const rawChannelType = rawInfo.channel_type ?? data.channel_type
    const channelTypeNum = Number(rawChannelType)
    const hasDirectType = Number.isFinite(channelTypeNum)
      ? channelTypeNum === 1
      : ['direct', 'private'].includes(String(rawChannelType ?? '').toLowerCase())
    const hasGroupType = Number.isFinite(channelTypeNum)
      ? channelTypeNum === 0
      : ['text', 'group', 'room', 'chat', 'channel'].includes(String(rawChannelType ?? '').toLowerCase())
    const isGroupMessage = hasDirectType
      ? false
      : hasGroupType
        ? true
        : data.message_type === 'group' || Boolean(data.group_id) || Boolean(rawInfo.group_id)
    const sessionChannelId = getString(rawInfo.channel_id) || getString(data.channel_id)
    const sessionGuildId = getString(rawInfo.guild_id) || getString(data.guild_id)
    // 群消息必须用群/频道 ID 作为会话，不能退化成发送者用户 ID
    const id = isGroupMessage
        ? getString(rawInfo.group_id) || getString(data.group_id) || sessionChannelId || sessionGuildId || ''
        : rawId
    if (!id || id === '0') return
    const isCurrentSession = Boolean(
        (
            sessionChannelId &&
            showChannelId &&
            sessionChannelId === showChannelId
        ) || (
            (!sessionChannelId || !showChannelId) &&
            (id === showId || targetId === showId || String(sessionChannelId || sessionGuildId || '') === showId)
        ),
    )
    // 在好友列表里找一下他
    const senderInfo = contactStore.userList.find((item) => {
        return String(item.user_id ?? '') === sender
    })
    const isImportant = senderInfo?.class_id == 9999

        // 预发送消息填充 ============================================
        // 列表内最近的一条 fake_msg（倒序查找）
        let fakeMsg: typeof chatStore.messageList[number] | null = null
        for (let i = chatStore.messageList.length - 1; isCurrentSession && sender == loginId && i >= 0; i--) {
            const msg = chatStore.messageList[i]
            if (msg.fake_msg === true) {
                fakeMsg = msg
                break
            }
        }
        // 预发送消息刷新
        if (fakeMsg != null) {
            // 将这条消息直接替换掉
            const trueMsg = getMsgData(
                'message_list',
                buildMsgList([data]),
                msgPath.message_list,
            )
            getMessageList(trueMsg).then((trueMsg) => {
                if (trueMsg?.length == 1) {
                    // 使用消息对象引用直接更新，避免索引问题
                    fakeMsg.message = trueMsg[0].message
                    fakeMsg.raw_message = trueMsg[0].raw_message
                    fakeMsg.time = trueMsg[0].time
                    fakeMsg.fake_msg = undefined
                    fakeMsg.revoke = false
                }
            })
            return
        }

        // 刷新 favicon
        refreshFavicon()



        // 对消息进行一次格式化处理
        const list = normalizeNewIncomingMessage(data)

        if (list.length > 0) {
            // 保存到本地历史
            saveMessagesWithSideEffects(authStore.loginInfo.uin, list)
            data = list[0]
        }

        // 显示消息 ============================================
        if (id && isCurrentSession) {
            // 如果有正在输入的提示，清除它
            chatStore.chatInfo.show.appendInfo = undefined
            const cachedAvatar = getCachedUserAvatar(
                String(authStore.loginInfo.platform ?? ''),
                String(authStore.loginInfo.uin ?? ''),
                sender,
            )
            if (
                cachedAvatar &&
                (!senderObj.avatar || senderObj.avatar === '/img/icons/icon.svg')
            ) {
                senderObj.avatar = cachedAvatar
            }
            // 保存消息：优先使用 Satori 转换后的消息结构，避免 pathMap 解析失败导致右侧不更新
            const incoming = Array.isArray(data.message)
                ? data
                : normalizeNewIncomingMessage(data)[0] ?? data
            if (!incoming.infoList) {
                const groupId = getString(incoming.group_id)
                const userId = getString(incoming.user_id)
                incoming.infoList = {
                    message_id: getString(incoming.message_id),
                    private_id: groupId ? '' : userId,
                    group_id: groupId || undefined,
                    channel_id: getString(incoming.channel_id),
                    guild_id: getString(incoming.guild_id),
                    target_id: getString(incoming.target_id),
                    sender: userId,
                }
            }
            if (
                !chatStore.messageList.some((item) => {
                    return String(item.message_id) === String(incoming.message_id)
                })
            ) {
                chatStore.messageList.push(incoming)
                sendMsgAppendInfo(incoming)
                saveMessagesWithSideEffects(authStore.loginInfo.uin, [incoming])
            }
            // 抽个签
            const num = randomNum(0, 10000)
            if (num >= 400 && num <= 500) {
                logger.add(
                    LogType.INFO,
                    num.toString() + '，这只是个神秘的数字...',
                    undefined,
                    true,
                )
            }
            if (num === 495) {  // QED怎么能和芙兰无关？(◣_◢)吃我一发 QED [495年的波纹]
                const popInfo = {
                    html: qed,
                    button: [
                        {
                            text: '确定(O)',
                            fun: () => {
                                uiStore.popBoxList.shift()
                            },
                        },
                    ],
                }
                uiStore.popBoxList.push(popInfo)
            }
            qed_try_times++
        }

        // 通知判定预处理 ============================================
        // 对于其他不在消息里标记 atme、atall 的处理
        if (data.atme == undefined || data.atall == undefined) {
            if (!Array.isArray(data.message)) {
                data.message = []
            }
            data.message.forEach((item: any) => {
                if (item.type == 'at' && item.qq == loginId) {
                    data.atme = true
                }
            })
        }
        // 临时会话名字的特殊处理
        if (data.sub_type === 'group' && senderObj.nickname !== undefined) {
            senderObj.nickname = senderObj.user_id
        }
        // 检查群组有没有开启通知
        let isGroupNotice = false
        if (isGroupMessage) {
            const noticeInfo = Option.get('notice_group') ?? {}
            const list = noticeInfo[authStore.loginInfo.uin]
            if (list) {
                isGroupNotice = list.indexOf(id) >= 0
            }
        }

        const isTempGroupMessage = data.sub_type === 'group'
        const groupNoticeType = settingsStore.sysConfig.group_notice_type
        const privateNoticeType = settingsStore.sysConfig.private_notice_type ?? 'none'
        const hasForcedGroupInnerNotice = data.atme || data.atall || isImportant || isGroupNotice
        const allowGroupInnerNotice = isGroupMessage
            ? groupNoticeType !== 'none' || hasForcedGroupInnerNotice
            : privateNoticeType !== 'none'
        const allowGroupSystemNotice = isGroupMessage
            ? groupNoticeType === 'all'
            : privateNoticeType === 'all'

        // 会话状态更新 ============================================
        const sessionId = isTempGroupMessage ? sender : id
        const sessionKey = String(sessionChannelId || sessionId)
        const normalizedSessionId = normalizeSessionId(sessionKey)
        let session = contactStore.baseOnMsgList.get(normalizedSessionId)
            ?? contactStore.baseOnMsgList.get(normalizeSessionId(sessionId))
        if (!session) {
            if (isTempGroupMessage) {
                session = {
                    user_id: sender,
                    nickname: app.config.globalProperties.$t('临时会话'),
                    remark: senderObj.user_id,
                    group_id: data.group_id,
                    group_name: '',
                } as UserFriendElem & UserGroupElem
            } else {
                session = resolveIncomingSession(
                    contactStore.userList,
                    sessionId,
                    isGroupMessage,
                    getString(senderObj.nickname),
                )
            }
        }
        if (session) {
            if (isGroupMessage && data.group_name) {
                if (!session.group_name || session.group_name === String(sessionId)) {
                    session.group_name = String(data.group_name)
                }
            }
            Object.assign(session, formatMessageData(data, isGroupMessage), {
                channel_id: sessionChannelId || undefined,
                guild_id: sessionGuildId || undefined,
            })
            if (
                sender != loginId &&
                sender !== '' &&
                sender !== '0' &&
                !isCurrentSession &&
                allowGroupInnerNotice
            ) {
                if (!session.new_msg) {
                    session.new_msg = true
                    contactStore.newMsgCount++
                }
            }
            if (!isCurrentSession && allowGroupInnerNotice) {
                if (data.atme) { session.highlight = $t('[有人@你]') }
                if (data.atall) { session.highlight = $t('[@全体]') }
                if (isImportant) { session.highlight = $t('[特別关心]') }
            }
            if (!isGroupMessage && session._groupMember) {
                session._groupMember = false
            }
            if (isGroupMessage) {
                // 群消息同步到联系人列表，同时进入群会话列表
                contactStore.userList = upsertSessionContact(contactStore.userList, session)
            }
            setSessionContact(contactStore.baseOnMsgList, session)
            updateBaseOnMsgList()
        }

        // 通知判定 ============================================
        if (
            sender != loginId &&
            sender !== '' &&
            sender !== '0' &&
            allowGroupSystemNotice
        ) {
            logger.add(LogType.DEBUG, '通知判定：', {
                notShow: !isCurrentSession,
                notFocus: !document.hasFocus(),
                hidden: document.hidden,
                isImportant: isImportant
            })
            // 当前会话已打开时不弹系统通知，新消息交给右下角置底箭头提示
            if (!isCurrentSession) {
                // 准备消息内容
                let raw = getMsgRawTxt(data)
                raw = raw === '' ? data.raw_message : raw
                logger.add(LogType.INFO, '新消息通知：' + raw, undefined, true)
                if (data.group_name === undefined) {
                    // 检查消息内是否有群名，去列表里寻找
                    contactStore.userList.forEach((item) => {
                        if (item.group_id == data.group_id) {
                            data.group_name = item.group_name
                        }
                    })
                }
                const msgInfo = {
                    base_type: 'msg',

                    title: data.group_name ?? senderObj.nickname,
                    body:
                        isGroupMessage ? String(senderObj.nickname ?? '') + ':' + raw : raw,
                    tag: `${sessionId}/${data.message_id}`,
                    icon: '/img/icons/icon.svg',
                    image: undefined,
                    type: isGroupMessage ? 'group' : 'user',
                    is_important: isImportant,
                } as NotifyInfo
                if (Array.isArray(data.message)) {
                    data.message.forEach((item: MsgItemElem) => {
                        // 如果消息有图片，追加第一张图片
                        if (item.type === 'image' && msgInfo.image === undefined) {
                            msgInfo.image = item.url
                        }
                    })
                }
                const isGroupImportantNotice = isGroupMessage &&
                    (data.atme || data.atall || isImportant || isGroupNotice)
                if (isGroupImportantNotice && groupNoticeType !== 'none') {
                    new PopInfo().add(PopType.INFO, `${msgInfo.title}: ${msgInfo.body}`)
                }
                // 发送消息
                new Notify().notify(msgInfo)
            }
        }
}

/**
 * 刷新系统通知和其他内容，给系统通知响应用的
 */
export function updateSysInfo(
    _: string,
    __: { [key: string]: any },
    echoList: string[],
) {
    const contactStore = useContactStore()
    const flag = echoList[1]
    // 从系统通知列表里删除这条消息
    if (flag !== undefined) {
        const index = contactStore.systemNoticesList?.findIndex((item: any) => {
            return item.flag == flag
        })
        if (index !== -1) {
            contactStore.systemNoticesList?.splice(index, 1)
        }
    }
}
