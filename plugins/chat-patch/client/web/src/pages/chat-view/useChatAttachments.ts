import imageCompression from 'browser-image-compression'
import { onBeforeUnmount, watch, nextTick } from 'vue'
import { Logger, LogType, PopInfo, PopType } from '../../function/base'
import { MsgItemElem, SQCodeElem } from '../../function/elements/information'
import { addUploadTask, failUploadTask } from '../../components/FileManager.vue'
import type { ChatState } from './useChatState'

export function useChatAttachments(state: ChatState, handlers: { toMainInput: () => void; sendMsg: (echo?: string) => void }) {
    const {
        $t, viewerRef, uiStore, chatStore,
        tags, msg, imgCache, voiceRecording,
        pendingVoice, voiceMenuShow, voiceRecorder, sendCache,
    } = state

    const { toMainInput, sendMsg } = handlers

    // 会话切换后丢弃仍在等待授权或转换中的录音。
    let voiceRequest = 0
    let requesting = false
    function releaseVoice() {
        voiceRequest++
        requesting = false
        const recorder = voiceRecorder.value
        voiceRecorder.value = null
        voiceRecording.value = false
        pendingVoice.value = null
        voiceMenuShow.value = false
        if (!recorder) return
        recorder.onstop = null
        recorder.ondataavailable = null
        if (recorder.state !== 'inactive') recorder.stop()
        recorder.stream.getTracks().forEach(track => track.stop())
    }

    watch(() => state.props.chat, releaseVoice)
    onBeforeUnmount(releaseVoice)

    function removeNthOccurrence(source: string, token: string, ordinal: number): string {
        let index = -1
        for (let i = 0; i < ordinal; i++) {
            index = source.indexOf(token, index + 1)
            if (index < 0) return source
        }
        if (index < 0) return source
        return source.slice(0, index) + source.slice(index + token.length)
    }

    function mediaToken(index: number): string {
        const segment = sendCache.value[index]
        if (segment?.type === 'image') return '[图片]'
        if (segment?.type === 'at') {
            const id = String(segment.qq ?? segment.id ?? '')
            const member = chatStore.chatInfo.info.group_members.find((item) => {
                return String(item.user_id) === id
            })
            const name = String(segment.text || member?.card || member?.nickname || id)
            return '[@' + name + ']'
        }
        return '[SQ:' + index + ']'
    }

    function deleteImg(index: number) {
        imgCache.value.delete(index)
        const segment = sendCache.value[index]
        if (segment?.type === 'image') {
            let imageOrdinal = 0
            for (let i = 0; i <= index; i++) {
                if (sendCache.value[i]?.type === 'image') imageOrdinal++
            }
            msg.value = removeNthOccurrence(msg.value, '[图片]', imageOrdinal)
        } else {
            msg.value = msg.value.replace(
                '[SQ:' + index + ']',
                '',
            )
            msg.value = msg.value.replace(
                '[SQ:' + index,
                '',
            )
        }
    }

    async function editImg(key: number) {
        const img = imgCache.value.get(key)
        if (!img) return
        if (!viewerRef?.value) return
        const dataurl = await viewerRef.value.edit(img)
        imgCache.value.set(key, dataurl)
    }

    function addSpecialMsg(data: SQCodeElem) {
        const input = (document.getElementById( 'main-input') as HTMLTextAreaElement | HTMLInputElement) ??
            (document.getElementById( 'main-input-ex') as HTMLTextAreaElement | HTMLInputElement)
        if (data !== undefined) {
            if (data.msgObj.type === 'at') {
                const id = String(data.msgObj.qq ?? data.msgObj.id ?? '')
                const member = chatStore.chatInfo.info.group_members.find((item) => {
                    return String(item.user_id) === id
                })
                data.msgObj = {
                    ...data.msgObj,
                    qq: id,
                    text: String(member?.card || member?.nickname || id),
                }
            }
            const index = sendCache.value.length
            sendCache.value.push(data.msgObj)
            if (!data.addText) return index

            const sqCode = mediaToken(index)
            const atSpace = data.msgObj.type === 'at' ? ' ' : ''

            if (data.addTop === true) {
                msg.value = sqCode + atSpace + msg.value
            } else {
                const selectionStart = input?.selectionStart
                const selectionEnd = input?.selectionEnd ?? selectionStart
                if(selectionStart != null) {
                    const first = msg.value.substring(0, selectionStart)
                    const last = msg.value.substring(selectionEnd!, msg.value.length)
                    msg.value = first + sqCode + atSpace + last
                    nextTick(()=>{
                        const cursor = selectionStart + sqCode.length + atSpace.length
                        input.selectionStart = cursor
                        input.selectionEnd = cursor
                    })
                } else {
                    msg.value += sqCode + atSpace
                }
            }
            return index
        }
        return -1
    }

    function addImg(event: ClipboardEvent) {
        if (!(event.clipboardData && event.clipboardData.items)) {
            return
        }
        for (
            let i = 0, len = event.clipboardData.items.length;
            i < len;
            i++
        ) {
            const item = event.clipboardData.items[i]
            if (item.kind === 'file') {
                setImg(item.getAsFile())
                event.preventDefault()
            }
        }
    }

    function runSelectImg() {
        const input = document.getElementById('choice-pic')
        if (input) {
            input.click()
        }
    }

    function selectImg(event: Event) {
        tags.value.showMoreDetail = false
        const sender = event.target as HTMLInputElement
        if (sender && sender.files) {
            setImg(sender.files[0])
        }
    }

    function runSelectFile() {
        const input = document.getElementById('choice-file')
        if (input) {
            input.click()
        }
    }

    function runSelectVideo() {
        const input = document.getElementById('choice-video')
        if (input) {
            input.click()
        }
    }

    function selectFile(event: Event) {
        tags.value.showMoreDetail = false
        const sender = event.target as HTMLInputElement
        if (sender.files != null) {
            const file = sender.files[0]
            const fileName = file.name
            const size = file.size
            if (size > 500 * 1024 * 1024) {
                const popInfo = {
                    title: $t('提醒'),
                    html: `<span>${$t('文件大于 500MB。发送速度可能会非常缓慢；确认要发送吗？')}</span>`,
                    button: [
                        {
                            text: $t('发送'),
                            fun: () => {
                                uiStore.popBoxList.shift()
                            },
                        },
                        {
                            text: $t('取消'),
                            master: true,
                            fun: () => {
                                uiStore.popBoxList.shift()
                            },
                        },
                    ],
                }
                uiStore.popBoxList.push(popInfo)
            } else {
                sendFile(file, fileName)
            }
            sender.value = ''
        }
    }

    function selectVideo(event: Event) {
        tags.value.showMoreDetail = false
        const sender = event.target as HTMLInputElement
        if (sender.files != null) {
            const file = sender.files[0]
            const fileName = file.name
            const size = file.size
            if (size > 500 * 1024 * 1024) {
                new PopInfo().add(PopType.ERR, $t('视频文件不能超过 500MB'))
            } else {
                sendVideo(file, fileName)
            }
            sender.value = ''
        }
    }

    function sendMedia(file: File, fileName: string | null, type: string) {
        const displayName = fileName ?? file.name ?? $t('未知文件')
        const taskId = addUploadTask({
            fileName: displayName,
            fileSize: file.size,
            execute: (onProgress) => {
                const reader = new FileReader()
                reader.onprogress = (event) => {
                    if (event.lengthComputable) {
                        onProgress(event.loaded, event.total)
                    }
                }
                reader.readAsDataURL(file)
                reader.onloadend = () => {
                    let base64data = reader.result as string
                    base64data = base64data.substring(
                        base64data.indexOf('base64,') + 7,
                        base64data.length,
                    )
                    sendCache.value = []
                    imgCache.value.clear()
                    msg.value = ''
                    addSpecialMsg({
                        addText: true,
                        msgObj: {
                            type,
                            file: 'base64://' + base64data,
                            name: displayName,
                        },
                    })
                    sendMsg('sendFileBack_' + taskId)
                }
                reader.onerror = () => {
                    failUploadTask(taskId, '文件读取失败')
                }
            }
        })
    }

    function sendFile(file: File, fileName: string | null) {
        sendMedia(file, fileName, 'file')
    }

    function sendVideo(file: File, fileName: string | null) {
        sendMedia(file, fileName, 'video')
    }

    async function isGifImage(file: File): Promise<boolean> {
        if (file.type === 'image/gif' || /\.gif$/i.test(file.name || '')) return true
        try {
            const buffer = await file.slice(0, 6).arrayBuffer()
            const bytes = new Uint8Array(buffer)
            return bytes.length >= 6
                && bytes[0] === 0x47
                && bytes[1] === 0x49
                && bytes[2] === 0x46
                && bytes[3] === 0x38
                && (bytes[4] === 0x37 || bytes[4] === 0x39)
                && bytes[5] === 0x61
        } catch {
            return false
        }
    }

    async function setImg(file: File | null) {
        const popInfo = new PopInfo()
        if (!file) return
        if (!file.type.includes('image/')) return
        if (file.size === 0) return
        const isGif = await isGifImage(file)

        if (file.size > 3145728 && !isGif) {
            const options = { maxSizeMB: 3, useWebWorker: true }
            try {
                popInfo.add(PopType.INFO, $t('正在压缩图片 ……'))
                const compressedFile = await imageCompression(file, options)
                new Logger().add(
                    LogType.INFO,
                    '图片压缩成功，原大小：' +
                        file.size / 1024 / 1024 +
                        ' MB，压缩后大小：' +
                        compressedFile.size / 1024 / 1024 +
                        ' MB',
                )
                setImg(compressedFile)
            } catch (error) {
                new Logger().error(error as Error, '图片压缩失败')
                popInfo.add(PopType.INFO, $t('压缩图片失败'))
            }
            return
        }

        const dataUrl = await fileToDataURL(file)
        const id = sendCache.value.length
        const data = {
            type: 'image',
            text: `[${$t('图片')}]`,
        }
        imgCache.value.set(id, dataUrl)
        addSpecialMsg({
            addText: true,
            msgObj: data,
        })
    }

    async function fileToDataURL(file: File): Promise<string> {
        return new Promise((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = function(event) {
                if (!event.target) reject(new Error('读取文件失败'))
                else resolve(event.target.result as string)
            }
            reader.onerror = function(error) {
                reject(error)
            }
            reader.readAsDataURL(file)
        })
    }

    function blobToBase64(blob: Blob): Promise<string> {
        return new Promise((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = function(event) {
                const dataUrl = String(event.target?.result ?? '')
                const index = dataUrl.indexOf('base64,')
                resolve(index >= 0 ? dataUrl.slice(index + 7) : dataUrl)
            }
            reader.onerror = function(error) {
                reject(error)
            }
            reader.readAsDataURL(blob)
        })
    }

    function toggleVoiceMenu() {
        if (voiceRecording.value) {
            voiceRecorder.value?.stop()
            voiceMenuShow.value = false
            return
        }
        voiceMenuShow.value = !voiceMenuShow.value
    }

    async function startVoiceRecord() {
        voiceMenuShow.value = false
        if (voiceRecording.value || requesting) return
        if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
            new PopInfo().add(PopType.ERR, $t('当前浏览器不支持录音'))
            return
        }
        const request = ++voiceRequest
        let stream: MediaStream | undefined
        requesting = true
        try {
            if (navigator.permissions?.query) {
                try {
                    const status = await navigator.permissions.query({
                        name: 'microphone' as PermissionName,
                    })
                    if (status.state === 'denied') {
                        new PopInfo().add(PopType.ERR, $t('麦克风权限被拒绝，请在浏览器设置中允许访问麦克风'))
                        return
                    }
                } catch {
                    // 部分浏览器不支持 micro 权限查询，继续用 getUserMedia 尝试
                }
            }
            if (voiceRequest !== request) return
            stream = await navigator.mediaDevices.getUserMedia({ audio: true })
            if (voiceRequest !== request) {
                stream.getTracks().forEach(track => track.stop())
                return
            }
            const voiceChunks: Blob[] = []
            const recorder = new MediaRecorder(stream)
            voiceRecorder.value = recorder
            voiceRecording.value = true
            recorder.ondataavailable = (event) => {
                if (event.data.size > 0) voiceChunks.push(event.data)
            }
            recorder.onstop = async () => {
                voiceRecording.value = false
                voiceRecorder.value = null
                stream.getTracks().forEach((track) => track.stop())
                const blob = new Blob(voiceChunks, {
                    type: recorder.mimeType || 'audio/webm',
                })
                const base64 = await blobToBase64(blob)
                if (request !== voiceRequest) return
                const voiceName = recorder.mimeType.includes('mp4') ? 'voice.m4a' : 'voice.webm'
                const audioMime = recorder.mimeType.includes('mp4') ? 'audio/mp4' : 'audio/webm'
                if (voiceChunks.length > 0) {
                    pendingVoice.value = {
                        type: 'record',
                        file: 'base64://' + base64,
                        url: `data:${audioMime};base64,${base64}`,
                        fileName: voiceName,
                        name: $t('语音'),
                    } as MsgItemElem
                    msg.value = ''
                    sendCache.value = []
                    imgCache.value.clear()
                }
            }
            recorder.start()
        } catch (error) {
            stream?.getTracks().forEach(track => track.stop())
            if (voiceRequest !== request) return
            voiceRecording.value = false
            voiceRecorder.value = null
            if (error instanceof DOMException && error.name === 'NotAllowedError') {
                new PopInfo().add(PopType.ERR, $t('麦克风权限被拒绝，请在浏览器设置中允许访问麦克风'))
            }
            new Logger().error(error as Error, $t('录音失败'))
        } finally {
            if (voiceRequest === request) requesting = false
        }
    }

    function cancelPendingVoice() {
        pendingVoice.value = null
        voiceMenuShow.value = false
        msg.value = ''
        toMainInput()
    }

    function selectVoiceFile() {
        voiceMenuShow.value = false
        const input = document.getElementById('choice-audio') as HTMLInputElement | null
        input?.click()
    }

    async function selectAudioFile(event: Event) {
        const input = event.target as HTMLInputElement
        const file = input.files?.[0]
        input.value = ''
        if (!file) return
        if (!file.type.startsWith('audio/') && !/\.(mp3|wav|m4a|aac|ogg|webm|flac)$/i.test(file.name)) {
            new PopInfo().add(PopType.ERR, $t('请选择音频文件'))
            return
        }
        const request = voiceRequest
        const dataUrl = await fileToDataURL(file)
        if (voiceRequest !== request) return
        pendingVoice.value = {
            type: 'record',
            file: dataUrl,
            url: dataUrl,
            fileName: file.name,
            name: $t('语音'),
        } as MsgItemElem
        msg.value = ''
        sendCache.value = []
        imgCache.value.clear()
    }

    return {
        mediaToken, deleteImg, editImg, addSpecialMsg,
        addImg, runSelectImg, selectImg, runSelectFile,
        runSelectVideo, selectFile, selectVideo, toggleVoiceMenu,
        startVoiceRecord, cancelPendingVoice, selectVoiceFile, selectAudioFile,
    }
}

export type ChatAttachments = ReturnType<typeof useChatAttachments>
