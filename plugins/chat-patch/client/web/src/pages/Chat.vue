<!--
 * @FileDescription: 聊天面板页面
 * @Author: Stapxs
 * @Date:
 *      2022/08/14
 *      2022/12/12
 * @Version:
 *      1.0 - 初始版本
 *      1.5 - 重构为 ts 版本，代码格式优化
-->

<template>
    <div id="chat-pan"
        v-move="chatMoveOptions"
        :class="'chat-pan' +
            (uiStore.openSideBar ? ' open' : '') +
            (['linux', 'win32'].includes(backend.platform ?? '') ? ' withBar' : '')"
        :style="{
            'background-image': toBackgroundImageStyle(!settingsStore.sysConfig.chat_more_blur ? settingsStore.sysConfig.chat_background : ''),
            'background-position': settingsStore.sysConfig.chat_background_align ?? 'center',
            'background-size': settingsStore.sysConfig.chat_background_fit ?? 'cover'
        }"
        @v-move-right.prevent="exitWin()">
        <slot name="chat-extra" />
        <!-- 聊天基本信息 -->
        <div class="info">
            <font-awesome-icon class="back" :icon="['fas', 'angle-left']" @click="exitWin" />
            <img data-avatar :src="chat.show.avatar || '/img/icons/icon.svg'" @error="avatarError">
            <div class="info">
                <p>
                    {{ chat.show.name }}
                    <template
                        v-if="chat.show.type == 'group'">
                        ({{
                            chat.info.group_members.length
                        }})
                    </template>
                </p>
                <span v-if="chat.show.temp">
                    {{ $t('来自群聊：{group}', { group: chat.show.temp }) }}
                </span>
                <span v-else>
                    <template v-if="chat.show.appendInfo">
                        {{ chat.show.appendInfo }}
                    </template>
                    <template v-else>
                        {{
                            list[list.length - 1] ? $t('上次消息 - {time}', {
                                time: Intl.DateTimeFormat(trueLang, {
                                    hour: 'numeric',
                                    minute: 'numeric',
                                    second: 'numeric',
                                }).format(new Date(list[list.length - 1].time * 1000)),
                            }) : $t('暂无消息')
                        }}
                    </template>
                </span>
            </div>
            <div class="space" />
            <div class="more">
                <font-awesome-icon :icon="['fas', 'ellipsis-vertical']" @click="openChatInfoPan" />
            </div>
        </div>
        <!-- 加载中指示器 -->
        <div :class=" 'loading' + (uiStore.nowGetHistory && uiStore.canLoadHistory ? ' show' : '')">
            <font-awesome-icon :icon="['fas', 'spinner']" />
            <span>{{ $t('加载中') }}</span>
        </div>
        <!-- 消息显示区 -->
        <div id="msgPan" ref="msgPan" class="chat"
            style="scroll-behavior: smooth"
            @scroll="chatScroll($event, details[3].open)">
            <template v-if="!details[3].open">
                <div v-if="!renderStart && !uiStore.canLoadHistory" class="note note-nomsg">
                    <hr>
                    <a>{{ $t('没有更多消息了') }}</a>
                </div>
                <div v-if="uiStore.loadHistoryFail" class="note note-nomsg">
                    <hr>
                    <a>{{ $t('获取历史记录失败') }}</a>
                </div>
                <!-- 时间戳，在下滑加载的时候会显示，方便在大段的相连消息上让用户知道消息时间 -->
                <NoticeBody v-if="uiStore.nowGetHistory && list.length > 0"
                    :data="{ sub_type: 'time', time: list[0].time }" />
                <div :class="{ 'chat-stream': !settingsStore.sysConfig.opt_fast_animation }">
                    <template v-for="(msgIndex, index) in renderedMessages" :key="msgIndex.fake_message_id ?? msgIndex.message_id ?? (renderStart + index)">
                        <!-- 时间戳 -->
                        <NoticeBody
                            v-if="isShowTime(renderedMessages[index - 1]?.time, msgIndex.time)"
                            :key="'notice-time-' + (msgIndex.time / ( 4 * 60 )).toFixed(0)"
                            :data="{ sub_type: 'time', time: msgIndex.time }" />
                        <!-- [已删除]消息 -->
                        <NoticeBody
                            v-if="isDeleteMsg(msgIndex)"
                            :key="'delete-' + msgIndex.message_id"
                            :data="{ sub_type: 'delete' }" />
                        <!-- 消息体 -->
                        <MsgBody v-else-if="(msgIndex.post_type === 'message' ||
                                     msgIndex.post_type === 'message_sent') &&
                                     msgIndex.message.length > 0"
                            :key="msgIndex.fake_message_id ?? msgIndex.message_id"
                            :selected="multipleSelectList.includes(msgIndex.message_id) || tags.menuDisplay.menuSelectedMsgId == msgIndex.message_id"
                            :selecting="multipleSelectList.length > 0"
                            :data="msgIndex"
                            @click="msgClick($event, msgIndex)"
                            @show-menu="showMsgMeun"
                            @scroll-to-msg="scrollToMsg"
                            @image-loaded="imgLoadedScroll"
                            @left-move="replyMsg"
                            @send-poke="sendPoke"
                            @content-rendered="scrollBottomAfterLayout" />
                        <!-- 其他通知消息 -->
                        <NoticeBody v-else-if="msgIndex.post_type === 'notice'"
                            :id="msgIndex.message_id ?? (renderStart + index)"
                            :key="'notice-' + (renderStart + index)"
                            :data="msgIndex" />
                    </template>
                </div>
            </template>
            <template v-else>
                <!-- 搜索消息结果显示 -->
                <TransitionGroup
                    :name="settingsStore.sysConfig.opt_fast_animation ? '' : 'msglist'"
                    tag="div">
                    <template v-for="(msgIndex, index) in tags.search.list">
                        <!-- 时间戳 -->
                        <NoticeBody
                            v-if="isShowTime(tags.search.list[index - 1]?.time, msgIndex.time)"
                            :key="'notice-time-' + index"
                            :data="{ sub_type: 'time', time: msgIndex.time }" />
                        <!-- 消息体 -->
                        <MsgBody v-if=" (msgIndex.post_type === 'message' ||
                                     msgIndex.post_type === 'message_sent') &&
                                     msgIndex.message.length > 0"
                            :key="msgIndex.fake_message_id ?? msgIndex.message_id"
                            :selected="multipleSelectList.includes(msgIndex.message_id) || tags.menuDisplay.menuSelectedMsgId == msgIndex.message_id"
                            :selecting="multipleSelectList.length > 0"
                            :data="msgIndex"
                            @scroll-to-msg="scrollToMsg"
                            @show-menu="showMsgMeun"
                            @image-loaded="imgLoadedScroll"
                            @left-move="replyMsg"
                            @content-rendered="scrollBottomAfterLayout" />
                    </template>
                </TransitionGroup>
            </template>
            <span ref="chatPadding" class="chat-padding">&nbsp;</span>
        </div>
        <!-- 滚动到底部悬浮标志 -->
        <div class="new-msg"
            :style="{ 'opacity': tags.showBottomButton ? 1 : 0 }"
            @click="scrollBottom(true)">
            <div class="ss-card">
                <font-awesome-icon :icon="['fas', 'angle-down']" />
                <span v-if="NewMsgNum > 0">{{ NewMsgNum }}</span>
            </div>
        </div>
        <!-- 底部区域 -->
        <div id="send-more" ref="sendMore" class="more">
            <!-- 功能附加 -->
            <div>
                <div>
                    <!-- 表情面板 -->
                    <Transition name="pan">
                        <FacePan v-show="details[1].open"
                            @add-special-msg="addSpecialMsg" @send-msg="sendMsg" />
                    </Transition>
                    <!-- 精华消息 -->
                    <Transition name="pan">
                        <div v-show="details[2].open && chat.info.jin_info.list.length > 0"
                            class="ss-card jin-pan">
                            <div>
                                <font-awesome-icon :icon="['fas', 'message']" />
                                <span>{{ $t('精华消息') }}</span>
                                <font-awesome-icon :icon="['fas', 'xmark']" @click="details[2].open = !details[2].open" />
                            </div>
                            <div
                                class="jin-pan-body"
                                @scroll="jinScroll">
                                <div v-for="(item, index) in chat.info.jin_info.list"
                                    :key="'jin-' + index">
                                    <div>
                                        <img data-avatar :src="item.sender_avatar || '/img/icons/icon.svg'">
                                        <div>
                                            <a>{{ item.sender_nick }}</a>
                                            <span>{{ item.sender_time ? Intl.DateTimeFormat(
                                                      trueLang,
                                                      {
                                                          hour: 'numeric',
                                                          minute: 'numeric',
                                                      },
                                                  ).format(new Date(item.sender_time * 1000))
                                                      : '' }}
                                                {{ $t('发送') }}</span>
                                        </div>
                                        <span>{{
                                            $t('{time}，由 {name} 设置', {
                                                time: item.sender_time ? Intl.DateTimeFormat(
                                                    trueLang,
                                                    {
                                                        hour: 'numeric',
                                                        minute: 'numeric',
                                                    },
                                                ).format(new Date(item.sender_time * 1000)) : '',
                                                name: item.add_digest_nick,
                                            })
                                        }}</span>
                                    </div>
                                    <div class="context">
                                        <template
                                            v-for="(context, indexc) in item.msg_content"
                                            :key="'jinc-' + index + '-' + indexc">
                                            <span v-if="context.type === 'text'">
                                                {{ context.data.text }}
                                            </span>
                                            <EmojiFace v-if="context.type === 'face'"
                                                :emoji="Emoji.get(Number(context.data.id))" />
                                            <img v-if="context.type === 'image'"
                                                :src="context.data.url"
                                                @click="viewerEssImg(context.data.url)">
                                        </template>
                                    </div>
                                </div>
                                <div v-show="tags.isJinLoading" class="jin-pan-load">
                                    <font-awesome-icon :icon="['fas', 'spinner']" />
                                </div>
                            </div>
                        </div>
                    </Transition>
                </div>
                <!-- 多选指示器 -->
                <div :class=" multipleSelectList.length > 0 ? 'select-tag show' : 'select-tag'">
                    <div>
                        <font-awesome-icon :icon="['fas', 'share-from-square']" @click="showForWard('individual-messages')" />
                        <span>{{ $t('逐条转发') }}</span>
                    </div>
                    <div>
                        <font-awesome-icon :icon="['fas', 'share']" @click="showForWard('merged-messages')" />
                        <span>{{ $t('合并转发') }}</span>
                    </div>
                    <div>
                        <font-awesome-icon :icon="['fas', 'scissors']" />
                        <span>{{ $t('截图') }}</span>
                    </div>
                    <div>
                        <font-awesome-icon :icon="['fas', 'trash-can']" @click="delMsgs" />
                        <span>{{ $t('删除') }}</span>
                    </div>
                    <div>
                        <font-awesome-icon :icon="['fas', 'copy']" @click="copyMsgs" />
                        <span>{{ $t('复制') }}</span>
                    </div>
                    <div>
                        <font-awesome-icon :icon="['fas', 'xmark']" @click="recallMsgs" />
                        <span>{{ $t('撤回') }}</span>
                    </div>
                    <div>
                        <span @click="multipleSelectList = []">{{ multipleSelectList.length }}</span>
                        <span>{{ $t('取消') }}</span>
                    </div>
                </div>
                <!-- 图片指示器 -->
                <Transition name="img-pan">
                    <div v-show="imgCache.size > 0"
                        :class="{
                            'img-pan': true,
                            'ss-card': true,
                        }"
                        @wheel="($event.currentTarget as HTMLElement).scrollLeft += $event.deltaY">
                        <div class="imgs">
                            <div v-for="[key, value] in imgCache"
                                :key="'imgCache-' + key">
                                <div class="img-btns">
                                    <div @click="editImg(key)">
                                        <font-awesome-icon :icon="['fas', 'pencil']" />
                                    </div>
                                    <hr>
                                    <div @click="deleteImg(key)">
                                        <font-awesome-icon style="color: var(--color-red)" :icon="['fas', 'xmark']" />
                                    </div>
                                </div>
                                <div class="img">
                                    <img :src="value" alt="[图片]">
                                </div>
                                <span>#{{ key }}</span>
                            </div>
                        </div>
                    </div>
                </Transition>
                <!-- 搜索指示器 -->
                <div :class="details[3].open ? 'search-tag show' : 'search-tag'">
                    <font-awesome-icon :icon="['fas', 'search']" />
                    <span>{{ settingsStore.sysConfig.enable_local_history ? $t('搜索已保存的消息') : $t('搜索已加载的消息') }}</span>
                    <div @click="closeSearch">
                        <font-awesome-icon :icon="['fas', 'xmark']" />
                    </div>
                </div>
                <!-- 回复指示器 -->
                <div :class="tags.isReply ? 'replay-tag show' : 'replay-tag'">
                    <font-awesome-icon :icon="['fas', 'reply']" />
                    <span>{{
                        selectedMsg === null ?
                            '' : selectedMsg.sender.nickname + ': ' + getMsgRawTxt(selectedMsg)
                    }}</span>
                    <div @click="cancelReply">
                        <font-awesome-icon :icon="['fas', 'xmark']" />
                    </div>
                </div>
                <!-- At 指示器 -->
                <div
                    :class="atFindList != null ? 'at-tag show' : 'at-tag'"
                    contenteditable="true"
                    @blur="choiceAt(undefined)">
                    <div v-for="(item, index) in atFindList != null ? atFindList : []"
                        :key="'atFind-' + item.user_id"
                        :class="{ selected: index === atSelectedIndex }"
                        @click="choiceAt(item.user_id)">
                        <img :src="'/img/icons/icon.svg'">
                        <span>{{
                            item.card != '' && item.card != null ? item.card : item.nickname
                        }}</span>
                        <a>{{ item.user_id }}</a>
                    </div>
                    <div v-if="atFindList?.length == 0" class="emp">
                        <span>{{ $t('没有找到匹配的群成员') }}</span>
                    </div>
                </div>
                <!-- 更多功能 -->
                <div :class="(tags.showMoreDetail ? 'more-detail show' : 'more-detail') +
                    (voiceMenuShow ? ' voice-menu-open' : '')"
                    @click="voiceMenuShow = false">
                    <div
                        :title="$t('图片')"
                        @click="runSelectImg">
                        <font-awesome-icon :icon="['fas', 'image']" />
                        <input id="choice-pic" type="file" accept="image/*" style="display: none"
                            @change="selectImg">
                        <label for="choice-pic" class="sr-only">{{ $t('选择图片') }}</label>
                    </div>
                    <div
                        :title="$t('文件')"
                        @click="runSelectFile">
                        <font-awesome-icon :icon="['fas', 'folder']" />
                        <input id="choice-file" type="file"
                            style="display: none" @change="selectFile">
                        <label for="choice-file" class="sr-only">{{ $t('选择文件') }}</label>
                    </div>
                    <div
                        :title="$t('视频')"
                        @click="runSelectVideo">
                        <font-awesome-icon :icon="['fas', 'video']" />
                        <input id="choice-video" type="file" accept="video/*"
                            style="display: none" @change="selectVideo">
                        <label for="choice-video" class="sr-only">{{ $t('选择视频') }}</label>
                    </div>
                    <div class="voice-menu-wrap">
                        <div
                            :title="voiceRecording ? $t('停止录音') : $t('发送语音')"
                            :class="{ active: voiceRecording }"
                            @click.stop="toggleVoiceMenu">
                            <font-awesome-icon :icon="['fas', voiceRecording ? 'stop' : 'microphone']" />
                        </div>
                        <div v-if="voiceMenuShow" class="voice-menu" @click.stop>
                            <div @click="startVoiceRecord">{{ $t('浏览器录音') }}</div>
                            <div @click="selectVoiceFile">{{ $t('音频文件') }}</div>
                        </div>
                        <input id="choice-audio" type="file" accept="audio/*"
                            style="display: none" @change="selectAudioFile">
                    </div>
                    <div class="space" />
                    <div :title="$t('搜索消息')" @click="openSearch">
                        <font-awesome-icon :icon="['fas', 'search']" />
                    </div>
                </div>
            </div>
            <!-- 消息发送框 -->
            <div>
                <div class="send-tool-buttons">
                    <div class="send-tool-button"
                        v-menu.prevent="_=>moreFunClick()"
                        @click="moreFunClick(settingsStore.sysConfig.quick_send)">
                        <font-awesome-icon v-if="tags.showMoreDetail || details.find(item => item.open)" :icon="['fas', 'minus']" />
                        <font-awesome-icon v-else-if="settingsStore.sysConfig.quick_send == 'default'" :icon="['fas', 'plus']" />
                        <font-awesome-icon v-else-if="settingsStore.sysConfig.quick_send == 'img'" :icon="['fas', 'image']" />
                        <font-awesome-icon v-else-if="settingsStore.sysConfig.quick_send == 'file'" :icon="['fas', 'folder']" />
                    </div>
                    <div
                        class="send-tool-button custom-element-toggle"
                        :class="{ active: customElementMode }"
                        :title="$t('自定义元素')"
                        :aria-pressed="customElementMode"
                        role="button"
                        @click="toggleCustomElementMode">
                        <font-awesome-icon :icon="['fas', 'code']" />
                    </div>
                </div>
                <div>
                    <form
                        :class="{ 'custom-element-form': customElementMode }"
                        @submit="mainSubmit">
                        <template v-if="pendingVoice">
                            <div id="voice-pending-input" class="voice-pending" role="button"
                                @click="cancelPendingVoice">
                                <span>[{{ $t('语音') }}]</span>
                                <font-awesome-icon :icon="['fas', 'xmark']" />
                            </div>
                        </template>
                        <template v-else-if="customElementMode">
                            <label for="custom-element-type" class="sr-only">{{ $t('元素类型') }}</label>
                            <input
                                id="custom-element-type"
                                ref="customElementTypeInput"
                                v-model="customElementType"
                                class="custom-element-type-input"
                                type="text"
                                autocomplete="off"
                                placeholder="text / img / file"
                                :disabled="uiStore.openSideBar || chat.info.me_info.shut_up_timestamp > 0">
                            <template v-if="settingsStore.sysConfig.send_key === 'none'">
                                <label for="main-input" class="sr-only">{{ $t('消息输入框') }}</label>
                                <input
                                    id="main-input"
                                    ref="mainInput"
                                    v-model="msg"
                                    class="custom-element-content-input"
                                    type="text"
                                    autocomplete="off"
                                    placeholder="URL / content"
                                    :disabled="uiStore.openSideBar || chat.info.me_info.shut_up_timestamp > 0"
                                    @keydown="mainAtKey"
                                    @keyup="mainKeyUp"
                                    @click="selectSQIn"
                                    @input="handleInput">
                            </template>
                            <template v-else>
                                <label for="main-input-ex" class="sr-only">{{ $t('消息输入框') }}</label>
                                <textarea
                                    id="main-input-ex"
                                    ref="mainInput"
                                    v-model="msg"
                                    class="custom-element-content-input"
                                    type="text"
                                    placeholder="URL / content"
                                    :disabled="uiStore.openSideBar"
                                    @keydown="mainKey"
                                    @keyup="mainKeyUp"
                                    @click="selectSQIn"
                                    @input="handleInput"
                                    @compositionstart="handleCompositionStart"
                                    @compositionend="handleCompositionEnd" />
                            </template>
                        </template>
                        <template v-else>
                        <template v-if="settingsStore.sysConfig.send_key === 'none'">
                            <label for="main-input" class="sr-only">{{ $t('消息输入框') }}</label>
                            <input
                                id="main-input"
                                ref="mainInput"
                                v-model="msg"
                                type="text"
                                autocomplete="off"
                                :disabled="uiStore.openSideBar || chat.info.me_info.shut_up_timestamp > 0"
                                :placeholder="
                                    chat.info.me_info.shut_up_timestamp > 0
                                        ? $t('已被禁言至：{time}', {
                                            time: Intl.DateTimeFormat(
                                                trueLang, getTimeConfig(
                                                    new Date(chat.info.me_info.shut_up_timestamp * 1000),
                                                ),
                                            ).format(new Date(chat.info.me_info.shut_up_timestamp * 1000)),
                                        }) : ''"
                                @paste="addImg"
                                @keydown="mainAtKey"
                                @keyup="mainKeyUp"
                                @click="selectSQIn"
                                @input="handleInput">
                        </template>
                        <template v-else>
                            <label for="main-input-ex" class="sr-only">{{ $t('消息输入框') }}</label>
                            <textarea id="main-input-ex"
                                ref="mainInput"
                                v-model="msg"
                                type="text"
                                :disabled="uiStore.openSideBar"
                                @paste="addImg"
                                @keydown="mainKey"
                                @keyup="mainKeyUp"
                                @click="selectSQIn"
                                @input="handleInput"
                                @compositionstart="handleCompositionStart"
                                @compositionend="handleCompositionEnd" />
                        </template>
                        </template>
                    </form>
                    <slot name="main-input-button" />
                    <div @click="sendMsg('sendMsgBack')">
                        <font-awesome-icon v-if="details[3].open" :icon="['fas', 'search']" />
                        <font-awesome-icon v-else :icon="['fas', 'angle-right']" />
                    </div>
                </div>
            </div>
            <div />
        </div>
        <!-- 合并转发消息预览器 -->
        <MergePan ref="mergePan" />
        <!-- 消息右击菜单 -->
        <Teleport to="body">
            <div :class="'msg-menu' + (['linux', 'win32'].includes(backend.platform ?? '') ? ' withBar' : '')">
                <div v-show="tags.showMsgMenu" class="msg-menu-bg" @click="closeMsgMenu" />
                <div id="msgMenu" :class="tags.showMsgMenu ?
                    'ss-card msg-menu-body show' : 'ss-card msg-menu-body'">
                    <div v-show="tags.menuDisplay.add" @click="forwardSelf()">
                        <div><font-awesome-icon :icon="['fas', 'plus']" /></div>
                        <a>{{ $t('+ 1') }}</a>
                    </div>
                    <div v-show="tags.menuDisplay.relpy" @click="menuReplyMsg(true)">
                        <div><font-awesome-icon :icon="['fas', 'message']" /></div>
                        <a>{{ $t('回复') }}</a>
                    </div>
                    <div v-show="tags.menuDisplay.forward" @click="showForWard()">
                        <div><font-awesome-icon :icon="['fas', 'share']" /></div>
                        <a>{{ $t('转发') }}</a>
                    </div>
                    <div v-show="tags.menuDisplay.select" @click="intoMultipleSelect()">
                        <div><font-awesome-icon :icon="['fas', 'circle-check']" /></div>
                        <a>{{ $t('多选') }}</a>
                    </div>
                    <div v-show="tags.menuDisplay.copy" @click="copyMsg">
                        <div><font-awesome-icon :icon="['fas', 'clipboard']" /></div>
                        <a>{{ $t('复制') }}</a>
                    </div>
                    <div v-show="tags.menuDisplay.copySelect" @click="copySelectMsg">
                        <div><font-awesome-icon :icon="['fas', 'code']" /></div>
                        <a>{{ $t('复制选中文本') }}</a>
                    </div>
                    <div v-show="tags.menuDisplay.copyImg" @click="copyImg">
                        <div><font-awesome-icon :icon="['fas', 'object-ungroup']" /></div>
                        <a>{{ $t('复制图片') }}</a>
                    </div>
                    <div v-show="tags.menuDisplay.downloadImg != false" @click="downloadImg">
                        <div><font-awesome-icon :icon="['fas', 'floppy-disk']" /></div>
                        <a>{{ $t('下载图片') }}</a>
                    </div>
                    <div v-show="tags.menuDisplay.revoke" @click="revokeMsg">
                        <div><font-awesome-icon :icon="['fas', 'xmark']" /></div>
                        <a>{{ $t('撤回') }}</a>
                    </div>
                    <div v-show="tags.menuDisplay.reedit" @click="reeditMsg">
                        <div><font-awesome-icon :icon="['fas', 'pencil']" /></div>
                        <a>{{ $t('重新编辑') }}</a>
                    </div>
                    <div v-show="tags.menuDisplay.at"
                        @click="selectedMsg ? addSpecialMsg({ msgObj: { type: 'at', qq: Number(selectedMsg.sender.user_id) }, addText: true, }): '';
                                toMainInput();
                                closeMsgMenu()">
                        <div><font-awesome-icon :icon="['fas', 'at']" /></div>
                        <a>{{ $t('提及') }}</a>
                    </div>
                    <div v-show="tags.menuDisplay.remove" @click="removeUser">
                        <div><font-awesome-icon :icon="['fas', 'trash-can']" /></div>
                        <a>{{ $t('移出群聊') }}</a>
                    </div>
                    <div v-show="tags.menuDisplay.jumpToMsg" @click="jumpSearchMsg">
                        <div><font-awesome-icon :icon="['fas', 'arrow-up-right-from-square']" /></div>
                        <a>{{ $t('跳转到消息') }}</a>
                    </div>
                    <div @click="consoleLogMsg">
                        <div><font-awesome-icon :icon="['fas', 'screwdriver-wrench']" /></div>
                        <a>{{ $t('调试信息') }}</a>
                    </div>
                </div>
            </div>
        </Teleport>
        <!-- 群 / 好友信息弹窗 -->
        <Transition name="chat-info-float" :duration="{ enter: 300, leave: 200 }">
            <Info ref="infoRef" :chat="chat" :tags="tags"
                @close="openChatInfoPan" />
        </Transition>
        <!-- 转发面板 -->
        <Transition>
            <div v-if="tags.showForwardPan" class="forward-pan">
                <div class="ss-card card">
                    <header>
                        <span>{{ $t('转发消息') }}</span>
                        <font-awesome-icon :icon="['fas', 'xmark']" @click="cancelForward" />
                    </header>
                    <label for="chat-forward-search" class="sr-only">{{ $t('搜索转发对象') }}</label>
                    <input id="chat-forward-search" :placeholder="$t('搜索 ……')" @input="searchForward">
                    <div>
                        <div v-for="data in forwardList"
                            :key=" 'forwardList-' + (data.user_id ?? data.group_id)"
                            @click="forwardMsg(data)">
                            <img loading="lazy"
                                :title="forwardDisplayName(data)"
                                :src="data.avatar || '/img/icons/icon.svg'">
                            <div>
                                <p>
                                    {{ forwardDisplayName(data) }}
                                </p>
                                <span>{{ data.group_id ? $t('群组') : $t('好友') }}</span>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="bg" @click="cancelForward" />
            </div>
        </Transition>
        <div class="bg" :style="{
            'backdrop-filter': `blur(${!settingsStore.sysConfig.chat_more_blur ? settingsStore.sysConfig .chat_background_blur : 0}px)`
        }" />
    </div>
</template>

<script setup lang="ts">
import { Logger } from '../function/base'
import { get } from '../function/option'
import Info from '../pages/Info.vue'
import MsgBody from '../components/MsgBody.vue'
import NoticeBody from '../components/NoticeBody.vue'
import FacePan from '../components/FacePan.vue'
import MergePan from '../components/MergePan.vue'
import { watch, onMounted, onBeforeUnmount, nextTick, reactive } from 'vue'
import { vMenu, vMove, VMoveOptions } from '../function/utils/appUtil'
import { getTimeConfig } from '../function/utils/systemUtil'
import { getMsgRawTxt, isShowTime, isDeleteMsg } from '../function/utils/msgUtil'
import { backend } from '../runtime/backend'
import { toBackgroundImageStyle } from '../function/utils/backgroundUtil'
import Emoji from '../function/model/emoji'
import EmojiFace from '../components/EmojiFace.vue'
import { useSessionHistoryStore } from '../state/sessionHistory'
import { avatarError } from '../function/utils/avatarUtil'
import { useChatState } from './chat-view/useChatState'
import { useChatLayout } from './chat-view/useChatLayout'
import { useChatAttachments } from './chat-view/useChatAttachments'
import { useMessageMenu } from './chat-view/useMessageMenu'
import { useChatActions } from './chat-view/useChatActions'
import { useChatInput } from './chat-view/useChatInput'

defineOptions({ name: 'ViewChat' })

const { chat, list } = defineProps<{
    chat: any
    list: any[]
    imgView?: any
}>()

//#region == 窗口移动相关 ==================================================
const state = useChatState({ get chat() { return chat }, get list() { return list } })
const layout = useChatLayout(state, {
    closeMsgMenu: () => menu.closeMsgMenu(),
    closeSearch: () => actions.closeSearch(),
})
const attachments = useChatAttachments(state, {
    toMainInput: () => actions.toMainInput(),
    sendMsg: (echo) => actions.sendMsg(echo),
})
const menu = useMessageMenu(state, layout, attachments, {
    toMainInput: () => actions.toMainInput(),
    reedit: (data) => actions.reedit(data),
})
const actions = useChatActions(state, layout, attachments, menu)
const input = useChatInput(state, layout, attachments, actions)

const {
    $t, connectionStore, uiStore, settingsStore, contactStore,
    mergePan, msgPan, chatPadding, sendMore,
    mainInput, customElementTypeInput, multipleSelectList, tags,
    details, msgMenus, NewMsgNum, msg,
    customElementMode, customElementType, oldMsg, imgCache,
    voiceRecording, pendingVoice, voiceMenuShow, sendCache,
    selectedMsg, atFindList, atSelectedIndex, forwardList,
    trueLang, HISTORY_INITIAL_LIMIT, renderStart, renderedMessages,
    shouldKeepChatAtBottom,
} = state
const {
    scrollToMsg, startSelfRefresh, scheduleResizeMainInput, setupChatPaddingObserver,
    setupChatLayoutObserver, scrollBottomAfterLayout, jumpSearchMsg, updateBottomButtonVisibility,
    chatScroll, scrollBottom, imgLoadedScroll,
} = layout
const {
    deleteImg, editImg, addSpecialMsg, addImg,
    runSelectImg, selectImg, runSelectFile, runSelectVideo,
    selectFile, selectVideo, toggleVoiceMenu, startVoiceRecord,
    cancelPendingVoice, selectVoiceFile, selectAudioFile,
} = attachments
const {
    showMsgMeun, initMenuDisplay, menuReplyMsg, replyMsg,
    cancelReply, consoleLogMsg, cancelForward, forwardDisplayName,
    searchForward, showForWard, forwardSelf, intoMultipleSelect,
    forwardMsg, copyMsg, copySelectMsg, copyImg,
    downloadImg, revokeMsg, reeditMsg, removeUser,
    closeMsgMenu,
} = menu
const {
    openChatInfoPan, toMainInput, sendMsg, updateList,
    msgClick, delMsgs, copyMsgs, recallMsgs,
    handleInput, openSearch, closeSearch, sendPoke,
    reedit, jinScroll, viewerEssImg, toggleCustomElementMode,
    moreFunClick, getTargetWin, exitWin,
} = actions
const {
    mainKey, mainAtKey, handleCompositionStart, handleCompositionEnd,
    mainKeyUp, mainSubmit, choiceAt, selectSQIn,
} = input

const chatMoveOptions: VMoveOptions<HTMLDivElement> = {
    beforeHook: (_) => {
        const target = getTargetWin()
        if (!target) return
        target.style.transition = 'all 0s'
        const pan = document.getElementById('chat-pan')
        if (!pan) return
        const chatEl = pan.getElementsByClassName('chat')[0] as HTMLDivElement
        if(chatEl)
            chatEl.style.overflowY = 'hidden'
    },
    moveHook: (_, move: number) => {
        const target = getTargetWin()
        if (!target) return
        target.style.transform = 'translateX(' + move + 'px)'
    },
    endHook: (_) => {
        const pan = document.getElementById('chat-pan')
        const chatEl = pan?.getElementsByClassName('chat')[0] as HTMLDivElement
        if(chatEl) {
            chatEl.style.overflowY = 'scroll'
        }
        const target = getTargetWin()
        if (!target) return
        target.style.transition = 'transform 0.3s'
        target.style.transform = ''
    },
    rightLimit: {
        value: 100,
        type: '%',
    },
    speedCondition: {
        minMove: {
            value: 0.5 * uiStore.inch,
            type: 'px',
        },
        minSpeed: 5 * uiStore.inch,
    },
    moveCondition: {
        minMove: {
            value: 33,
            type: '%',
        }
    },
}
//#endregion

function resetState() {
    NewMsgNum.value = 0
    customElementMode.value = false
    customElementType.value = ''
    tags.value = {
        sendTag: 'REFUSE',
        showBottomButton: false,
        showMoreDetail: false,
        showMsgMenu: false,
        showForwardPan: false,
        openChatInfo: false,
        isReply: false,
        isJinLoading: false,
        onAtFind: false,
        menuDisplay: {
            menuSelectedMsgId: null,
            jumpToMsg: false,
            add: true,
            relpy: true,
            forward: true,
            select: true,
            copy: true,
            copySelect: false,
            copyImg: false,
            downloadImg: false,
            revoke: false,
            reedit: false,
            at: true,
            poke: false,
            remove: false,
            respond: false,
            showRespond: true,
            config: false,
        },
        search: {
            userId: -1,
            list: reactive(list),
        },
        msgTouch: {
            x: -1,
            y: -1,
            msgOnTouchDown: false,
            onMove: 'no',
        },
        checkNewLineFlag: false,
    }
    msgMenus.value = []
    shouldKeepChatAtBottom.value = true
}

watch(() => chat, () => {
    resetState()
    renderStart.value = Math.max(0, list.length - HISTORY_INITIAL_LIMIT)
    sendCache.value = []
    imgCache.value.clear()
    multipleSelectList.value = []
    initMenuDisplay()
    nextTick(() => {
        scheduleResizeMainInput()
        scrollBottomAfterLayout()
        updateBottomButtonVisibility()
    })
    startSelfRefresh()
    const history = useSessionHistoryStore()
    const sessionId = chat.show.id
    const session = [...contactStore.userList].find(i => (i.user_id ?? i.group_id) === sessionId)
    if (session) history.add(session)
})

watch(() => msg.value, (_newMsg, oldMsgVal) => {
    oldMsg.value = oldMsgVal
    scheduleResizeMainInput()
})

let disposed = false
let backListener: Promise<{ remove(): Promise<void> }> | undefined
onBeforeUnmount(() => {
    disposed = true
    void backListener?.then(handle => handle.remove()).catch(error => new Logger().error(error, '移除返回事件监听失败'))
})

onMounted(() => {
    startSelfRefresh()
    const history = useSessionHistoryStore()
    const sessionId = chat.show.id
    const session = [...contactStore.userList].find(i => (i.user_id ?? i.group_id) === sessionId)
    if (session) history.add(session)

    updateList(list.length, 0)
    watch(() => [list.length, list.at(-1)?.message_id, list.at(-1)?.fake_msg] as const,
        ([length], [previous]) => {
            if (!uiStore.nowGetHistory && (shouldKeepChatAtBottom.value || length < previous)) {
                renderStart.value = Math.max(0, length - HISTORY_INITIAL_LIMIT)
            }
            updateList(length, previous)
            if (length && !previous) nextTick(scrollBottom)
        },
    )
    watch(() => chat.info.jin_info.list.length, () => {
            tags.value.isJinLoading = false
        },
    )
    if (backend.type === 'capacitor' && backend.platform === 'android' &&
        backend.function && 'plugins' in backend.function) {
        // 保存 Capacitor 返回的句柄，只移除当前组件的监听器。
        const handle = backend.function.plugins.App?.addListener?.('backButton', () => {
            if (!disposed) exitWin()
        })
        if (handle) backListener = Promise.resolve(handle)
    }
    watch(() => connectionStore.backTimes, () => {
        exitWin()
    })
    nextTick(() => {
        if (disposed) return
        setupChatPaddingObserver()
        setupChatLayoutObserver()
        scheduleResizeMainInput()
        scrollBottomAfterLayout()
        updateBottomButtonVisibility()
    })
})
</script>

<style scoped src="./chat-view/chat.css"></style>
