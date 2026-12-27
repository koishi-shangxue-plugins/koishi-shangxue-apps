import app from '../main';
import Option from './option';
import { buildMsgList, getMsgData, parseMsgList, getMsgRawTxt, updateBaseOnMsgList, updateLastestHistory } from '../function/utils/msgUtil';
import { delay } from '../function/utils/systemUtil';
import { reloadUsers, reloadCookies, updateMenu, loadJsonMap, sendIdentifyData, sendStatEvent } from '../function/utils/appUtil';
import { markRaw, nextTick } from 'vue';
import { PopInfo, PopType } from './base';
import { Connector, loadGroupMembersFromCache, login, saveConnectionToHistory, saveSentSelfMessage } from './connect';
import { GroupFileElem, GroupFileFolderElem, GroupMemberInfoElem } from './elements/information';
import { Notify } from './notify';
import { backend } from '../runtime/backend';
import { saveMessagesWithSideEffects } from './utils/localHistoryUtil';
import { addDownloadTask, completeUploadTask } from '../components/FileManager.vue';
import { Img } from './model/img';
import { ensurePinyinLoaded, isPinyinReady } from './utils/pinyin';
import { useAuthStore } from '../state/auth';
import { useContactStore } from '../state/contact';
import { useChatStore } from '../state/chat';
import { useStickerStore } from '../state/sticker';
import { useUIStore } from '../state/ui';
import { useSettingsStore } from '../state/settings';
import { useQzoneStore } from '../state/qzone';
import { findSessionContact, getSessionId, normalizeSessionId } from './utils/sessionUtil';
import { popInfo, msgPath, replaceMessagePaths, getDataObject, getString, logger, clearLoginWaveTimer, groupPreviewHydrator, resolvePinyinFirstChar, saveUser, saveClassInfo, formatMessageData, resetRimtime } from './message-runtime'
import { saveMsg, insertHistorySegmentAtAnchor, replaceMessageListInPlace, getMessageList } from './message-history'
import { updateSysInfo } from './message-events'

export const msgFunctions = {
    /**
     * 修改群成员信息回调
     */
    updateGroupMemberInfo: () => {
        const { $t } = app.config.globalProperties
        const uiStore = useUIStore()
        const chatStore = useChatStore()
        const popInfo = {
            title: $t('操作'),
            html: `<span>${$t('正在确认操作……')}</span>`
        }
        uiStore.popBoxList.push(popInfo)
        // 稍微等一下再刷新成员列表
        delay(1000).then(() => {
            void loadGroupMembersFromCache(String(chatStore.chatInfo.show.id))
            return delay(1000)
        }).then(() => {
            void loadGroupMembersFromCache(String(chatStore.chatInfo.show.id))
            uiStore.popBoxList.shift()
        })
    },

    /**
     * 保存 Bot 信息
     */
    getVersionInfo: (_: string, msg: { [key: string]: any }) => {
        const data = getMsgData('version_info', msg, msgPath.version_info)[0]

        if (data) {
            // 如果 runtime 存在（即不是第一次连接），且 app_name 不同，重置 runtime
            const authStore = useAuthStore()
            resetRimtime(
                authStore.botInfo.app_name != data.app_name && !login.status,
            )

            authStore.botInfo = data
            if (Option.get('open_ga_bot') !== false) {
                const appVersion = data.app_version ? ',' + data.app_version : ''
                const appInfo = data.app_name ? data.app_name + appVersion : '（未知）'

                sendStatEvent('connect', { method: data.app_name })
                sendIdentifyData({ bot_version: appInfo })
            }
            if (!login.status) {
                // 尝试动态载入对应的 pathMap
                if (data.app_name !== undefined) {
                    const getMap = loadJsonMap(data.app_name)
                    if (getMap != null) replaceMessagePaths(getMap)
                }
                // 继续获取后续内容
                Connector.send('get_login_info', {}, 'getLoginInfo')
            }
        }
    },

    /**
     * 保存账号信息
     */
    getLoginInfo: (_: string, msg: { [key: string]: any }) => {
        const msgBody = getMsgData('login_info', msg, msgPath.login_info)
        if (msgBody) {
            const data = msgBody[0]
            const authStore = useAuthStore()

            // 如果 runtime 存在（即不是第一次连接），且 uin 不同，重置 runtime
            resetRimtime(authStore.loginInfo.uin != data.uin && !login.status)

            // 完成登陆初始化
            authStore.loginInfo = data
            login.status = true

            // 保存用户信息到连接历史
            saveConnectionToHistory(login.address, login.token, data.uin, data.nickname)

            // 显示账户菜单
            updateMenu({
                parent: 'account',
                id: 'userName',
                action: 'label',
                value: data.nickname,
            })
            const title = `${data.nickname} `
            if (backend.platform == 'web') {
                document.title = title + '- Stapxs QQ Lite'
            } else {
                document.title = title
                backend.call(undefined, 'win:setTitle', false, title)
            }
            // 结束登录页面的水波动画
            clearLoginWaveTimer()
            // 跳转标签卡
            const barMsg = document.getElementById('bar-msg')
            if (barMsg != null) barMsg.click()
            // 加载列表消息
            reloadUsers()
            reloadCookies()
            // 尝试加载 QZore 列表
            if (authStore.jsonMap.get_qzone_feed) {
                Connector.send(authStore.jsonMap.get_qzone_feed.name, {}, 'getQzoneFeed')
            }
        }
    },

    /**
     * 补充登录信息
     * @deprecated 此功能在 OICQ 后的 bot 中没有再实现，暂时保留
     */
    getMoreLoginInfo: (_: string, msg: { [key: string]: any }) => {
        const authStore = useAuthStore()
        authStore.loginInfo.info = msg.data.data.result.buddy.info_list[0]
    },

    /**
     * 保存好友列表
     */
    getGroupList: (_: string, msg: { [key: string]: any }) => {
        saveUser(msg, 'group')
    },
    getFriendList: (_: string, msg: { [key: string]: any }) => {
        saveUser(msg, 'friend')
    },

    /**
     * 保存分组信息（独立保存）
     */
    getFriendCategory: (_: string, msg: { [key: string]: any }) => {
        const contactStore = useContactStore()
        const list = getMsgData(
            'friend_category',
            msg,
            msgPath.friend_category,
        ) as {
            class_id: number
            class_name: string
            sort_id: number
            users: number[]
        }[]
        if (list != undefined) {
            saveClassInfo(list)
        }
        // 刷新用户列表的分类信息
        list.forEach((item) => {
            item.users.forEach((id) => {
                contactStore.userList.forEach((user) => {
                    if (user.user_id == id && user.class_id == undefined) {
                        user.class_id = item.class_id
                        user.class_name = item.class_name
                    }
                })
            })
        })
    },

    /**
     * 获取群成员信息
     */
    getUserInfoInGroup: (_: string, msg: { [key: string]: any }) => {
        const chatStore = useChatStore()
        const payload = getDataObject(getDataObject(msg).data ?? msg)
        const info: Record<string, unknown> = { ...payload }
        const user = getDataObject(payload.user)
        if (info.user_id == null && user.id != null) {
            info.user_id = user.id
        }
        if (info.nickname == null && (user.name != null || user.nick != null)) {
            info.nickname = user.name ?? user.nick
        }
        if (info.card == null && (payload.nick != null || payload.name != null)) {
            info.card = payload.nick ?? payload.name
        }
        const shutUp = Number(info.shut_up_timestamp ?? info.shutup_time ?? 0)
        if (shutUp * 1000 < Date.now()) {
            info.shut_up_timestamp = 0
        }
        chatStore.chatInfo.info.me_info = info
    },

    /**
     * 保存群成员列表
     */
    getGroupMemberList: (_: string, msg: { [key: string]: any }) => {
        const chatStore = useChatStore()
        const raw = getDataObject(msg).data
        if (!Array.isArray(raw)) return
        const data = raw as GroupMemberInfoElem[]
        const sortAndSaveMembers = () => {
            const adminList = data.filter((item: GroupMemberInfoElem) => {
                return item.role === 'admin'
            })
            adminList.sort((a, b) => {
                if (a.py_start && b.py_start) {
                    return a.py_start.charCodeAt(0) - b.py_start.charCodeAt(0)
                }
                return 0
            })
            const createrList = data.filter((item: GroupMemberInfoElem) => {
                return item.role === 'owner'
            })
            const memberList = data.filter((item: GroupMemberInfoElem) => {
                return item.role !== 'admin' && item.role !== 'owner'
            })
            memberList.sort((a, b) => {
                if (a.py_start && b.py_start) {
                    return a.py_start.charCodeAt(0) - b.py_start.charCodeAt(0)
                }
                return 0
            })
            chatStore.chatInfo.info.group_members = createrList.concat(adminList.concat(memberList))
        }

        data.forEach((item: any) => {
            let name: string
            if (item.card != undefined && item.card != '') {
                name = item.card
            } else if (item.nickname != undefined && item.nickname != '') {
                name = item.nickname
            } else {
                name = item.user_id.toString()
            }

            // 获取拼音首字母
            item.py_start = resolvePinyinFirstChar(name.substring(0, 1))
        })
        sortAndSaveMembers()

        if (!isPinyinReady()) {
            void ensurePinyinLoaded().then((loaded) => {
                if (!loaded) return
                data.forEach((item: any) => {
                    let name: string
                    if (item.card != undefined && item.card != '') {
                        name = item.card
                    } else if (item.nickname != undefined && item.nickname != '') {
                        name = item.nickname
                    } else {
                        name = item.user_id.toString()
                    }
                    item.py_start = resolvePinyinFirstChar(name.substring(0, 1))
                })
                sortAndSaveMembers()
            })
        }
    },

    /**
     * 保存聊天记录
     */
    getChatHistoryFist: (_: string, msg: { [key: string]: any }) => {
        const uiStore = useUIStore()
        if (msg.data === null) {
            new PopInfo().add(
                PopType.ERR,
                app.config.globalProperties.$t('获取历史记录失败'),
            )
            uiStore.loadHistoryFail = true
            return
        }
        // 无论是否有本地预填充，都以网络数据替换（保证最新消息不遗漏）
        saveMsg(msg)
    },
    getChatHistoryGapFill: (
        _: string,
        msg: { [key: string]: any },
        metaArgs?: string[],
    ) => {
        const authStore = useAuthStore()
        const chatStore = useChatStore()
        // echo 格式：getChatHistoryGapFill_<anchorMsgId>
        // anchorMsgId 是 gap 之后第一条消息的 message_id（插入点）
        const anchorMsgId = metaArgs?.[1]
        if (!anchorMsgId || msg.data === null) return
        const rawList = getMsgData('message_list', msg, msgPath.message_list)
        getMessageList(rawList)
            .then((list) => {
                if (!list || list.length === 0) return
                const inserted = insertHistorySegmentAtAnchor(
                    chatStore.messageList,
                    anchorMsgId,
                    list,
                )
                if (inserted.length === chatStore.messageList.length) return
                replaceMessageListInPlace(inserted)
                // 同步存入本地 DB，以便下次直接从本地加载
                saveMessagesWithSideEffects(authStore.loginInfo.uin, list)
            })
            .catch(() => {})
    },
    getChatHistory: (_: string, msg: { [key: string]: any }) => {
        const uiStore = useUIStore()
        if (msg.data === null) {
            new PopInfo().add(
                PopType.ERR,
                app.config.globalProperties.$t('获取历史记录失败'),
            )
            uiStore.loadHistoryFail = true
            uiStore.historyBeforeTime = undefined
            uiStore.nowGetHistory = false
            return
        }
        const pan = document.getElementById('msgPan')
        if (pan) {
            const oldScrollHeight = pan.scrollHeight
            saveMsg(msg, 'top').then(() => {
                uiStore.nowGetHistory = false
                nextTick(() => {
                    setTimeout(() => {
                        logger.debug(`滚动前高度：${oldScrollHeight}，当前高度：${pan.scrollHeight}，滚动位置：${pan.scrollHeight - oldScrollHeight}`)
                        pan.style.scrollBehavior = 'unset'
                        // 纠正滚动位置
                        pan.scrollTop = pan.scrollHeight - oldScrollHeight
                        pan.style.scrollBehavior = 'smooth'
                    }, 200);
                })
            })
        }
    },

    getChatHistoryOnMsg: (
        _: string,
        msg: { [key: string]: any },
        echoList: string[],
    ) => {
        const contactStore = useContactStore()
        const id = String(echoList[1] ?? '')
        if (id) {
            try {
                // 对消息进行一次格式化处理
                let list = getMsgData('message_list', msg, msgPath.message_list)
                if (list != undefined) {
                    list = parseMsgList(
                        list,
                        msgPath.message_list.type,
                        msgPath.message_value,
                    )
                    // 更新消息列表
                    const onmsg = contactStore.baseOnMsgList.get(normalizeSessionId(id))
                        ?? findSessionContact(Array.from(contactStore.baseOnMsgList.values()), id)
                    if (onmsg && list[0]) {
                        const canonicalId = normalizeSessionId(getSessionId(onmsg))
                        Object.assign(onmsg, formatMessageData(list[0], Boolean(onmsg.group_id)))
                        contactStore.baseOnMsgList.set(canonicalId, onmsg)
                        updateBaseOnMsgList()
                    }
                }
            } catch (e) {
                // do nothing
            }
        }
    },

    /**
     * 发送消息后处理
     */
    sendMsgBack: (
        _: string,
        msg: { [key: string]: any },
        echoList: string[],
    ) => {
        const authStore = useAuthStore()
        const chatStore = useChatStore()
        const rawData = msg.data
        const firstData = Array.isArray(rawData) ? rawData[0] : rawData
        const firstRawId = getDataObject(firstData).id
            ?? getDataObject(rawData).id
        const realMessageId = getString(msg.message_id)
            || getString(getDataObject(rawData).message_id)
            || getString(getDataObject(firstData).id)
            || getString(getDataObject(firstData).message_id)
            || (firstRawId == null ? '' : String(firstRawId))
        if (realMessageId) msg.message_id = realMessageId
        if (echoList[1] == 'forward') {
            // PS：这儿写是写了转发成功，事实上不确定消息有没有真的发送出去（x
            popInfo.add(
                PopType.INFO,
                app.config.globalProperties.$t('消息已转发'),
            )
        } else if (echoList[1] == 'uuid') {
            const messageId = echoList[2]
            // 去 messagelist 里找到这条消息
            chatStore.messageList.forEach((item) => {
                if (item.message_id == messageId) {
                    item.message_id = msg.message_id
                    item.fake_msg = false
                    item.revoke = false
                    return
                }
            })
            const sentItem = chatStore.messageList.find((item) => {
                return String(item.fake_message_id ?? item.message_id) === String(messageId)
            })
            const chatInfo = chatStore.chatInfo.show
            const channelType = chatInfo.type === 'group' ? 'group' as const : 'user' as const
            const channelId = getString(msg.channel_id)
                || getString(msg.channelId)
                || getString(chatInfo.channel_id)
                || String(chatInfo.id)
            const guildId = getString(msg.guild_id) || getString(msg.guildId) || getString(chatInfo.guild_id)
            if (realMessageId) {
                void saveSentSelfMessage({
                    id: messageId,
                    platform: getString(authStore.loginInfo.platform),
                    selfId: getString(authStore.loginInfo.uin),
                    channelId,
                    guildId: guildId || undefined,
                    channelType,
                    messageId: realMessageId,
                    content: getString(sentItem?.raw_message) || getMsgRawTxt(sentItem ?? {}),
                    message: Array.isArray(sentItem?.message) ? sentItem.message : [],
                    source: 'webui',
                    sentAt: Number(sentItem?.local_time ?? sentItem?.timestamp_ms ?? Date.now()),
                    timestamp: Number(sentItem?.time) || Math.floor(Date.now() / 1000),
                    timestampMs: Number(sentItem?.local_time ?? sentItem?.timestamp_ms ?? Date.now()),
                    kind: String(sentItem?.message?.[0]?.type ?? 'text'),
                })
            }
            // 请求消息内容
            // PS：其实有消息通知的情况下不需要再去主动获取了
            // 但是为了兼容没有开启自身消息通知的情况，还是保留了这个功能
            Connector.send(
                authStore.jsonMap.get_message?.name ?? 'get_msg',
                { message_id: msg.message_id },
                'getSendMsg_' + msg.message_id,
            )
        }
    },
    sendFileBack: (
        _: string,
        msg: { [key: string]: any },
        echoList: string[],
    ) => {
        // 标记上传任务完成
        if (echoList[1] === 'task' && echoList[2] && echoList[3]) {
            const taskId = echoList[1] + '_' + echoList[2] + '_' + echoList[3]
            completeUploadTask(taskId)
        }
        const newEchoList = ['sendMsgBack', ...echoList.slice(4)]
        msgFunctions['sendMsgBack'](_, msg, newEchoList)
    },
    /**
     * 获取收藏表情
     */
    getRoamingStamp: (
        _: string,
        msg: { [key: string]: any },
        echoList: string[],
    ) => {
        const authStore = useAuthStore()
        const getCount = Number(echoList[1])
        const data = msg.data
        if (msgPath.roaming_stamp.reverse) {
            data.reverse()
        }
        const stickerStore = useStickerStore()
        const stickerCache = stickerStore.stickerCache ?? []
        if (stickerCache.length == 0) {
            stickerStore.stickerCache = data
        } else if (authStore.jsonMap.roaming_stamp.pagerType == 'full') {
            // 全量分页模式下不追加
            if (getCount > stickerCache.length + 48) {
                // 已经获取到所有内容了
                data.push('end')
            }
            stickerStore.stickerCache = data
        } else {
            stickerStore.stickerCache = stickerCache.concat(data)
        }
    },

    /**
     * 保存群补充信息
     * @deprecated 功能在后期更新中未被重构检查，可能存在问题
     */
    getMoreGroupInfo: (_: string, msg: { [key: string]: any }) => {
        const chatStore = useChatStore()
        chatStore.chatInfo.info.group_info = msg.data.data
    },

    /**
     * 保存好友补充信息
     * @deprecated 功能在后期更新中未被重构检查，可能存在问题
     */
    getMoreUserInfo: (_: string, msg: { [key: string]: any }) => {
        const chatStore = useChatStore()
        // chatStore.chatInfo.info.user_info =
        //     msg.data.data.result.buddy.info_list[0]
        const data = getMsgData('friend_info', msg, msgPath.friend_info)[0]
        data.regTime = new Date(data.reg_time).getTime()
        if (data) {
            chatStore.chatInfo.info.user_info = data
        }
    },

    /**
     * 获取群通知
     */
    getGroupNotices: (_: string, msg: { [key: string]: any }) => {
        const chatStore = useChatStore()
        const list = getMsgData('group_notices', msg, msgPath.group_notices)
        if (!list) return

        // 组装img信息
        let lastImg: Img | undefined
        for (const notice of list) {
            if (!notice.img_id || notice.img_id.length == 0) continue
            const img = markRaw(new Img(
                `https://p.qlogo.cn/gdynamic/${notice.img_id}/0/`
            ))
            if (lastImg) img.insertPrev(lastImg)
            notice.img = img
            lastImg = img
        }
        chatStore.chatInfo.info.group_notices = list
    },

    /**
     * 获取群文件列表
     */
    getGroupFiles: (_: string, msg: { [key: string]: any }) => {
        const chatStore = useChatStore()
        const list = getMsgData('group_files', msg, msgPath.group_files) as (GroupFileElem & GroupFileFolderElem)[]
        // 排序；文件夹在前，文件在后
        const folderList = list.filter((item) => {
            return item.folder_id
        })
        const fileList = list.filter((item) => {
            return item.file_id
        })
        // 对它们各自排序，文件夹按照 create_time 降序，文件按照 upload_time 降序
        folderList.sort((a, b) => {
            return b.create_time - a.create_time
        })
        fileList.sort((a, b) => {
            return b.upload_time - a.upload_time
        })
        // 合并
        chatStore.chatInfo.info.group_files = folderList.concat(fileList)
    },

    /**
     * 获取群文件文件夹文件
     */
    getGroupDirFiles: (_: string, msg: { [key: string]: any }, echoList: string[]) => {
        const chatStore = useChatStore()
        // TODO: 有分页

        // 默认使用主目录相同的结构，如果存在子目录结构的定义则使用子目录的结构
        let map = msgPath.group_files
        if (msgPath.group_folder_files.source) {
            map = msgPath.group_folder
        }
        const list = getMsgData('group_files', msg, map) as (GroupFileElem & GroupFileFolderElem)[]
        // 排序；文件夹在前，文件在后
        const folderList = list.filter((item) => {
            return item.folder_id
        })
        const fileList = list.filter((item) => {
            return item.file_id
        })
        // 对它们各自排序，文件夹按照 create_time 降序，文件按照 upload_time 降序
        folderList.sort((a, b) => {
            return b.create_time - a.create_time
        })
        fileList.sort((a, b) => {
            return b.upload_time - a.upload_time
        })
        // 寻找 item
        const folderId = echoList[1]
        const folder = chatStore.chatInfo.info.group_files.find((item: GroupFileFolderElem) => {
            return item.folder_id == folderId
        })
        if (folder) {
            folder.items = fileList
        }
    },

    /**
     * 下载文件（聊天中）
     */
    downloadFile: (_: string, msg: { [key: string]: any }, echoList: string[]) => {
        const data = getMsgData('file_download', msg, msgPath.file_download)[0]
        const url = data.file_url

        const fileName = decodeURIComponent(atob(echoList[2]))
        const fileSize = data.file_size || 0

        // 使用文件传输管理器下载
        addDownloadTask({
            fileName,
            fileSize,
            filePath: '',
            url
        })
    },

    /**
     * 下载文件（群文件）
     */
    downloadGroupFile: (_: string, msg: { [key: string]: any }, echoList: string[]) => {
        const data = getMsgData('file_download', msg, msgPath.file_download)[0]
        const url = data.file_url

        const fileName = decodeURIComponent(atob(echoList[2]))
        const fileSize = data.file_size || 0

        // 使用文件传输管理器下载
        addDownloadTask({
            fileName,
            fileSize,
            filePath: '',
            url
        })
    },

    /**
     * 文件预览下载
     */
    loadFileBase: (
        _: string,
        msg: { [key: string]: any },
        echoList: string[],
    ) => {
        const chatStore = useChatStore()
        const data = getMsgData('file_download', msg, msgPath.file_download)[0]
        let url = data.file_url
        const msgId = echoList[1]
        const ext = echoList[2]
        if (url) {
            // 寻找消息
            const msg = chatStore.messageList.find((item) => {
                return item.message_id == msgId
            })
            if (msg) {
                if (document.location.protocol == 'https:') {
                    // 判断文件 URL 的协议
                    // PS：Chrome 不会对 http 文件进行协议升级
                    if (url.toLowerCase().startsWith('http:')) {
                        url = 'https' + url.substring(url.indexOf('://'))
                    }
                }
                msg.fileView.url = url
                msg.fileView.ext = ext
            }
        }
    },

    /**
     * 保存精华消息
     */
    getJin: (_: string, msg: { [key: string]: any }) => {
        const chatStore = useChatStore()
        const jinList = getMsgData('group_essence', msg, msgPath.group_essence)
        const is_end = getMsgData(
            'is_end',
            msg,
            msgPath.group_essence.is_end,
        ) ?? [true]
        if (jinList && is_end) {
            if (chatStore.chatInfo.info.jin_info.list.length == 0) {
                chatStore.chatInfo.info.jin_info.list = jinList
            } else {
                const now_page = chatStore.chatInfo.info.jin_info.pages ?? 0

                chatStore.chatInfo.info.jin_info.list =
                    chatStore.chatInfo.info.jin_info.list.concat(jinList)
                chatStore.chatInfo.info.jin_info.pages = now_page + 1
            }
            chatStore.chatInfo.info.jin_info.is_end = is_end[0]
        }
    },

    /**
     * 获取发送的消息（消息发送后处理）
     * @deprecated 功能已被遗弃，暂时保留方法
     */
    getSendMsg: (
        _: string,
        msg: { [key: string]: any },
        echoList: string[],
    ) => {
        const authStore = useAuthStore()
        const chatStore = useChatStore()
        const msgInfo = getMsgData('message_info', msg.data, msgPath.message_info)
        if (msgInfo) {
            const info = msgInfo[0]
            if (echoList[1] !== info.message_id.toString()) {
                // 返回的不是这条消息，重新请求
                setTimeout(() => {
                    Connector.send(
                        authStore.jsonMap.get_message?.name ?? 'get_msg',
                        { message_id: echoList[1] },
                        'getSendMsg_' + echoList[1]
                    )
                }, 5000)
            } else {
                // 列表内最近的一条 fake_msg（倒序查找）
                let fakeMsg: typeof chatStore.messageList[number] | null = null
                for (let i = chatStore.messageList.length - 1; i > 0; i--) {
                    const msg = chatStore.messageList[i]
                    if (msg.fake_msg != undefined && info.sender == authStore.loginInfo.uin) {
                        fakeMsg = msg
                        break
                    }
                }
                // 预发送消息刷新
                if (fakeMsg != null) {
                    // 将这条消息直接替换掉
                    const trueMsg = getMsgData(
                        'message_list',
                        buildMsgList([msg.data]),
                        msgPath.message_list,
                    )
                    getMessageList(trueMsg).then((trueMsg) => {
                        if (trueMsg?.length == 1) {
                            const nextMessage = Array.isArray(trueMsg[0].message)
                                && trueMsg[0].message.some((item: any) => {
                                    if (item?.type !== 'text') return true
                                    const text = String(item?.text ?? item?.content ?? '')
                                    return text.trim() !== ''
                                })
                                ? trueMsg[0].message
                                : fakeMsg.message
                            // 使用消息对象引用直接更新，避免索引问题
                            if (Array.isArray(nextMessage)) fakeMsg.message = nextMessage
                            fakeMsg.raw_message = trueMsg[0].raw_message
                            fakeMsg.time = trueMsg[0].time
                            fakeMsg.fake_msg = undefined
                            fakeMsg.revoke = false
                        }
                    })
                }
            }
        }
    },

    /**
     * 设置消息已读
     */
    readMemberMessage: (_: string, msg: { [key: string]: any }) => {
        const authStore = useAuthStore()
        const data = msg.data[0]
        const msgName = authStore.jsonMap.set_message_read.private_name
        let private_name = authStore.jsonMap.set_message_read.private_name
        if (!private_name) private_name = msgName
        if (data.group_id != undefined) {
            Connector.send(
                msgName,
                {
                    message_id: data.message_id,
                    group_id: data.group_id,
                },
                'setMessageRead',
            )
        } else {
            Connector.send(
                private_name,
                {
                    message_id: data.message_id,
                    user_id: data.self_id,
                },
                'setMessageRead',
            )
        }
        // 关闭所有通知
        new Notify().closeAll(data.group_id ?? data.self_id)
    },

    /**
     * 系统通知后处理
     */
    setFriendAdd: updateSysInfo,
    setGroupAdd: updateSysInfo,

    /**
     * 获取会话历史
     */
    getRecentContact: (_: string, data: any) => {
        const authStore = useAuthStore()
        const contactStore = useContactStore()
        const settingsStore = useSettingsStore()
        const list = getMsgData('recent_contact', data, msgPath.recent_contact)
        if (list != undefined) {
            // user_id: /peerUin
            // time: /msgTime
            // chat_type: /chatType
            // 过滤掉 chatType 不是 1 和 2 的
            let back = list.filter((item) => {
                return item.chat_type == 1 || item.chat_type == 2
            })
            // 排除掉在置顶列表里的
            const topList = settingsStore.sysConfig.top_info as {
                [key: string]: number[]
            } | null
            if (topList != null) {
                const top = topList[authStore.loginInfo.uin]
                if (top != undefined) {
                    back = back.filter((item) => {
                        return top.indexOf(Number(item.user_id)) == -1
                    })
                }
            }
            // 去重
            back = back.filter((item, index, arr) => {
                return (
                    arr.findIndex((item2) => {
                        return item2.user_id == item.user_id
                    }) == index
                )
            })
            back.forEach((item) => {
                // 去消息列表里找一下它
                const user = contactStore.userList.find((user) => {
                    return user.user_id == item.user_id || user.group_id == item.user_id
                })
                if (user) {
                    contactStore.baseOnMsgList.set(String(item.user_id), user)
                    updateLastestHistory(user)
                }
            })
        }
        // “显示全部会话”会包含 recent_contact 之外的群；限流补取这些群的最后一条历史。
        groupPreviewHydrator.scheduleMissingSessions()
    },

    /**
     * 表情回应后处理
     */
    SendRespondBack: (
        _: string,
        __: { [key: string]: any },
        echoList: string[],
    ) => {
        const chatStore = useChatStore()
        const msgId = echoList[1]
        const id = Number(echoList[2])
        // 从消息列表中找到这条消息
        chatStore.messageList.forEach((item, index) => {
            if (item.message_id === msgId) {
                if (chatStore.messageList[index].emoji_like) {
                    // 寻找有没有 emoji_id 相同的
                    let hasAdd = false
                    chatStore.messageList[index].emoji_like.forEach(
                        (item: { emoji_id: number; count: number }) => {
                            if (item.emoji_id == id) {
                                item.count++
                                hasAdd = true
                            }
                        },
                    )
                    if (!hasAdd) {
                        chatStore.messageList[index].emoji_like.push({
                            emoji_id: id,
                            count: 1,
                        })
                    }
                } else {
                    chatStore.messageList[index].emoji_like = [
                        { emoji_id: id, count: 1 },
                    ]
                }
            }
        })
    },

    /**
     * 获取 cookie
     * @deprecated 暂时没用到他
     */
    getCookies: (
        _: string,
        msg: { [key: string]: any },
        echoList: string[],
    ) => {
        const authStore = useAuthStore()
        // 拆分 cookie
        const cookieObject = {} as { [key: string]: string }
        msg.data.cookies.split('; ').forEach((item: string) => {
            const key = item.split('=')[0]
            const value = item.split('=')[1]
            cookieObject[key] = value
        })
        // 计算 bkn
        const skey = cookieObject['skey'] || ''
        let hash = 5381

        for (let i = 0; i < skey.length; i++) {
            hash += (hash << 5) + skey.charCodeAt(i)
        }
        // 保存 cookie 和 bkn
        const domain = echoList[1]
        if (!authStore.loginInfo.webapi) authStore.loginInfo.webapi = {}
        if (!authStore.loginInfo.webapi[domain])
            authStore.loginInfo.webapi[domain] = {}
        authStore.loginInfo.webapi[domain].cookie = cookieObject
        authStore.loginInfo.webapi[domain].bkn = (
            hash & 0x7fffffff
        ).toString()
    },

    /**
     * 设置消息已读回调
     */
    setMessageRead() {
        // do nothing
    },

    /**
     * 获取 QQ 空间推送列表
     * @param _
     * @param msg
     */
    getQzoneFeed: (_: string, msg: { [key: string]: any }) => {
        const qzoneStore = useQzoneStore()
        const list = getMsgData('get_qzone_feed', msg, msgPath.get_qzone_feed)
        if (list) {
            qzoneStore.state.currentView = 'feed'
            qzoneStore.qzoneFeedList = list
        }
    },

    /**
     * 获取 QQ 空间“我的”列表
     * @param _
     * @param msg
     */
    getQzoneMsg: (_: string, msg: { [key: string]: any }) => {
        const qzoneStore = useQzoneStore()
        const list = getMsgData('get_qzone_msg', msg, msgPath.get_qzone_msg)
        if (list) {
            qzoneStore.state.currentView = 'my'
            if (qzoneStore.state.myPagePos === 0) {
                qzoneStore.qzoneFeedList = list
            } else {
                qzoneStore.qzoneFeedList = [
                    ...qzoneStore.qzoneFeedList,
                    ...list,
                ]
            }
            qzoneStore.state.myHasMore = list.length >= qzoneStore.state.myPageSize
        }
        qzoneStore.state.myLoading = false
    }
} as {
    [key: string]: (
        name: string,
        msg: { [key: string]: any },
        echoList?: string[],
    ) => void
}
