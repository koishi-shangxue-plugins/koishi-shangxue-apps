import app from '../../main';
import option from '../../function/option';
import semver from 'semver';
import appInfo from '../../../package.json';
import AboutPan from '../../components/AboutPan.vue';
import UpdatePan from '../../components/UpdatePan.vue';
import WelPan from '../../components/WelPan.vue';
import { KeyboardInfo } from '@capacitor/keyboard';
import { LogType, Logger, PopInfo, PopType } from '../../function/base';
import { Connector, login } from '../../function/connect';
import { useAuthStore } from '../../state/auth';
import { useContactStore } from '../../state/contact';
import { useUIStore } from '../../state/ui';
import { hslToRgb, rgbToHsl } from '../../function/utils/systemUtil';
import { markRaw, defineAsyncComponent, toRaw } from 'vue';
import { sendMsgRaw } from './msgUtil';
import { parseMsg } from '../sender';
import { Notify } from '../notify';
import { normalizeSessionId } from './sessionUtil';
import horizontalCss from '../../assets/css/append/mobile/append_mobile_horizontal.css?raw';
import verticalCss from '../../assets/css/append/mobile/append_mobile_vertical.css?raw';
import { ActionType, LocalNotificationSchema } from '@capacitor/local-notifications';
import { backend } from '../../runtime/backend';
import { NoticeBodyV3 } from '../elements/system';
import { popInfo, logger, openLink, reloadUsers, jumpToChat } from './navigation'

/**
* Windows：获取加载系统主题色
* @param color 颜色
*/
export function updateWinColor(color: string, type: string) {
    if (type == 'windows') {
        const red = parseInt(color.substr(0, 2), 16)
        const green = parseInt(color.substr(2, 2), 16)
        const blue = parseInt(color.substr(4, 2), 16)
        // 平衡颜色亮度
        const hsl = rgbToHsl(red, green, blue)
        const dark = option.get('opt_dark')
        let min = 0.35
        let max = 0.9
        if (dark == true) {
            min += (max - min) / 2
        } else {
            min = 0.35
            max -= (max - min) / 2
        }
        hsl[2] = min + hsl[2] * (max - min)
        const finalColor = hslToRgb(hsl[0], hsl[1], hsl[2])
        document.documentElement.style.setProperty(
            '--color-main',
            'rgb(' +
            finalColor[0] +
            ',' +
            finalColor[1] +
            ',' +
            finalColor[2] +
            ')',
        )
    } else if (type == 'macos') {
        document.documentElement.style.setProperty(
            '--color-main',
            '#' + color.substring(0, 6) + 'CF',
        )
    }
}
export async function loadWinColor() {
    const process = window.electron?.process
    let type = 'macos'
    if (process && process.platform == 'win32') {
        type = 'windows'
    }
    // 获取系统主题色
    updateWinColor(await backend.call(undefined, 'sys:getWinColor', true), type)
}

/**
* macOS：创建应用菜单
*/
export function createMenu() {
    const { $t } = app.config.globalProperties
    const contactStore = useContactStore()
    // MacOS：初始化菜单
    if (backend.isDesktop()) {
        // 初始化菜单
        const menuTitles = {} as { [key: string]: string }
        menuTitles.success = $t(
            '应用显示完成，应用初始化完成！欢迎使用 {name}！',
            {
                name: $t('Stapxs QQ Lite'),
            },
        )

        menuTitles.repo = import.meta.env.VITE_APP_REPO_NAME

        menuTitles.title = $t('Stapxs QQ Lite')
        menuTitles.about = $t('关于') + ' ' + $t('Stapxs QQ Lite')
        menuTitles.update = $t('检查更新…')
        menuTitles.hide = $t('隐藏') + ' ' + $t('Stapxs QQ Lite')
        menuTitles.hideOthers = $t('隐藏其他')
        menuTitles.unhide = $t('全部显示')
        menuTitles.quit = $t('退出') + ' ' + $t('Stapxs QQ Lite')

        menuTitles.close = $t('关闭窗口')

        menuTitles.edit = $t('编辑')
        menuTitles.undo = $t('撤销')
        menuTitles.redo = $t('重做')
        menuTitles.cut = $t('剪切')
        menuTitles.copy = $t('复制')
        menuTitles.paste = $t('粘贴')
        menuTitles.selectAll = $t('全选')

        menuTitles.account = $t('账户')
        menuTitles.login = $t('连接')
        menuTitles.logout = $t('登出')
        menuTitles.userList = $t('用户列表（{count}）', {
            count: contactStore.userList.length,
        })
        menuTitles.flushUser = $t('刷新列表…')

        menuTitles.help = $t('帮助')
        menuTitles.doc = $t('帮助文档')
        menuTitles.feedback = $t('在 Github 上反馈问题')
        menuTitles.license = $t('许可协议')

        backend.call(undefined, 'sys:createMenu', false,
            backend.type == 'tauri' ? { data: menuTitles } : menuTitles)
    }
}
export function updateMenu(config: { parent: string, id: string; action: string; value: string }) {
    // MacOS：更新菜单
    backend.call(undefined, 'sys:updateMenu', false, config)
}

/**
* Electron：注册系统 IPC
*/
export function createIpc() {
    const contactStore = useContactStore()
    const uiStore = useUIStore()
    // 服务发现
    backend.addListener(undefined, 'sys:serviceFound', (event, data) => {
        const info = data ?? event.payload
        setQuickLogin(info.address, info.port)
    })
    // bot 功能
    backend.addListener(undefined, 'bot:flushUser', () => {
        reloadUsers()
        popInfo.add(PopType.INFO, app.config.globalProperties.$t('刷新用户列表成功'))
    })
    backend.addListener(undefined, 'bot:logout', () => {
        option.remove('auto_connect')
        Connector.close()
    })
    backend.addListener(undefined, 'bot:quickReply', (event, data) => {
        const info = data ?? event.payload
        sendMsgRaw(info.id, info.type,
            parseMsg(info.content, [{ type: 'reply', id: String(info.msg) }], []), true)
        // 去消息列表内寻找，去除新消息标记
        const item = contactStore.baseOnMsgList.get(normalizeSessionId(info.id))
        if (item) {
            if (item.new_msg) {
                item.new_msg = false
                contactStore.newMsgCount--
            }
            item.highlight = undefined
            contactStore.baseOnMsgList.set(normalizeSessionId(info.id), item)
        }
    })
    // 应用功能
    backend.addListener(undefined, 'app:about', () => {
        const popInfo = {
            title: app.config.globalProperties.$t('关于') + ' ' +
                app.config.globalProperties.$t('Stapxs QQ Lite'),
            template: markRaw(AboutPan),
            templateValue: {
                showUI: false
            },
            allowQuickClose: false,
        }
        uiStore.popBoxList.push(popInfo)
    })
    backend.addListener(undefined, 'sys:handleUri', (event, data) => {
        logger.info(JSON.stringify(data ?? event.payload))
    })
    backend.addListener(undefined, 'app:changeTab', (event, name) => {
        window.focus()
        document.getElementById('bar-' + (name ?? event.payload).toLowerCase())?.click()
    })
    backend.addListener(undefined, 'app:openLink', (event, link) => {
        openLink(link ?? event.payload)
    })
    backend.addListener(undefined, 'app:error', (event, text) => {
        new Logger().add(LogType.ERR, text ?? event.payload)
    })
    backend.addListener(undefined, 'app:jumpChat', (event, data) => {
        const info = data ?? event.payload
        jumpToChat(info.userId, info.msgId)
        new Notify().closeAll(info.userId)
    })
    // 后端连接模式
    backend.addListener(undefined, 'onebot:onopen', (event, data) => {
        const info = data ?? event.payload
        Connector.onopen(info.address, info.token)
    })
    backend.addListener(undefined, 'onebot:onmessage', (event, message) => {
        Connector.onmessage(message ?? event.payload)
    })
    backend.addListener(undefined, 'onebot:onclose', (event, data) => {
        const info = data ?? event.payload
        Connector.onclose(info.code, info.reason || info.message, info.address, info.token)
    })
}

/**
* Capacitor：初始化移动平台
*/
export async function loadMobile() {
    const { $t } = app.config.globalProperties
    // Capacitor：相关初始化
    if (backend.isMobile()) {
        // 注册回调监听
        backend.addListener('Onebot', 'onebot:event', (data) => {
            const msg = JSON.parse(data.data)
            switch (data.type) {
                case 'onopen': {
                    login.creating = false
                    Connector.onopen(login.address, login.token)
                    break
                }
                case 'onmessage': Connector.onmessage(data.data); break
                case 'onclose': {
                    login.creating = false
                    Connector.onclose(msg.code, msg.message, login.address, login.token)
                    break
                }
                case 'onerror': {
                    login.creating = false
                    popInfo.add(PopType.ERR, $t('连接失败') + ': ' + msg.type, false);
                    break
                }
                case 'onServiceFound': setQuickLogin(msg.address, msg.port); break
                default: break
            }
        })
        // initial-scale 缩放固定为 0.9
        const viewport = document.getElementById('viewport')
        if (viewport) {
            (viewport as HTMLMetaElement).content =
                'width=device-width, initial-scale=0.9, maximum-scale=5, user-scalable=0'
        }
        // 通知
        const permission = await backend.call('LocalNotifications', 'checkPermissions', true)
        const permissionStr = permission || permission.display
        if (permissionStr.indexOf('prompt') != -1) {
            await backend.call('LocalNotifications', 'requestPermissions', false)
        } else if (permissionStr.indexOf('denied') != -1) {
            logger.error(null, '通知权限已被拒绝')
            logger.system('开发者阁下为什么要拒绝通知权限的请求呢？')
        } else {
            logger.debug('通知权限已开启')
            // 注册通知类型
            backend.call('LocalNotifications', 'registerActionTypes', false, {
                types: [{
                    id: 'msgQuickReply',
                    actions: [{
                        id: 'REPLY_ACTION',
                        title: '快速回复',
                        requiresAuthentication: true,
                        input: true,
                        inputButtonTitle: '发送',
                        inputPlaceholder: '输入回复内容……'
                    }]
                }] as ActionType[]
            })
            // 注册相关事件
            backend.addListener('LocalNotifications', 'localNotificationActionPerformed', (info) => {
                const contactStore = useContactStore()
                const notification =
                    info.notification as LocalNotificationSchema
                if (info.actionId == 'tap') {
                    // PS：通知被点击后会自动被关闭，所以这里不需要处理
                    jumpToChat(notification.extra.userId,
                        notification.extra.msgId)
                } else if (info.actionId == 'REPLY_ACTION') {
                    // 快速回复
                    sendMsgRaw(
                        notification.extra.userId,
                        notification.extra.chatType,
                        parseMsg(info.inputValue ?? '', [{ type: 'reply', id: String(notification.extra.msgId) }], []),
                        true
                    )
                    // 去消息列表内寻找，去除新消息标记
                    const item = contactStore.baseOnMsgList.get(String(notification.extra.userId))
                    if (item) {
                        if (item.new_msg) {
                            item.new_msg = false
                            contactStore.newMsgCount--
                        }
                        item.highlight = undefined
                        contactStore.baseOnMsgList.set(String(notification.extra.userId), item)
                    }
                }
            })
        }
        // 键盘
        backend.call('Keyboard', 'setAccessoryBarVisible', false, { isVisible: false })
        backend.call('Keyboard', 'setResizeMode', false, { mode: 'none' })
        backend.addListener('Keyboard', 'keyboardWillShow', async (info: KeyboardInfo) => {
            const keyboardHeight = info.keyboardHeight

            // 调整输入框高度
            const sendMore = document.getElementById('send-more')
            if (sendMore && keyboardHeight > window.innerHeight / 3) {
                sendMore.style.paddingBottom = '105px'
            }

            const safeArea = await backend.call('SafeArea', 'getSafeArea', true)
            const tabBar = document.getElementsByTagName('ul')[0]
            // iOS 26 后键盘背景是半透明的，不能让 webview 调整高度，会漏出背景的黑色
            // 干脆把所有的 iOS 版本处理方法都改为内部避让
            if (backend.platform == 'ios') {
                const baseApp = document.getElementById('base-app')
                // 使用键盘高度减去底部安全区域，不添加额外偏移量
                // 避免硬编码的 +100 导致 WebView 定位错误，引发键盘焦点丢失
                const keyboardOffset = Math.max(0, keyboardHeight - safeArea.bottom)
                if (safeArea && baseApp) {
                    baseApp.style.setProperty('--safe-area-bottom', keyboardOffset + 'px')
                }
                // 调整菜单高度
                if (safeArea && tabBar) {
                    tabBar.style.setProperty('padding-bottom', keyboardOffset + 'px', 'important')
                }
            }

            // 调整整个 HTML 的高度
            // PS：仅用于解决 Android 在全屏沉浸式下键盘遮挡问题
            // const html = document.getElementsByTagName('html')[0]
            // if (html && backend.platform == 'android') {
            //     html.style.height = `calc(100% - ${keyboardHeight + safeArea.top}px)`
            // }
        })
        backend.addListener('Keyboard', 'keyboardWillHide', async () => {
            const sendMore = document.getElementById('send-more')
            if (sendMore) {
                sendMore.style.paddingBottom = 'var(--safe-area-bottom)'
            }
            if (backend.platform == 'ios') {
                const baseApp = document.getElementById('base-app')
                const safeArea = await backend.call('SafeArea', 'getSafeArea', true)
                if (safeArea && baseApp) {
                    baseApp.style.setProperty('--safe-area-bottom', safeArea.bottom + 'px')
                }

                const tabBar = document.getElementsByTagName('ul')[0]
                if (tabBar) {
                    tabBar.style.paddingBottom = ''
                }
            }
            // 调整整个 HTML 的高度
            // PS：仅用于解决 Android 在全屏沉浸式下键盘遮挡问题
            const html = document.getElementsByTagName('html')[0]
            if (html && backend.platform == 'android') {
                html.style.height = 'calc(100%)'
            }
        })
        // 状态栏（Android）
        backend.call('NavigationBar', 'setTransparency', false, { isTransparent: true })
        backend.call('StatusBar', 'setOverlaysWebView', false, { overlay: true })
        backend.call('StatusBar', 'setBackgroundColor', false, { color: '#ffffff00' })
    }
}
// import windowsCss from '../../assets/css/append/mobile/append_windows.css?raw'
/**
* 装载补充样式
*/
export async function loadAppendStyle() {
    const platform = backend.platform
    logger.info('正在装载补充样式……')
    if (platform != undefined) {
        import(`../../assets/css/append/append_${platform}.css`)
            .then(() => {
                logger.info(`${platform} 平台附加样式加载完成`)
            })
            .catch(() => {
                logger.info('未找到对应平台的附加样式：' + platform)
            })
    }

    // 添加手机端样式
    const updateCss = (appendCss = '') => {
        const cssStype = document.getElementById('mobile-css')

        const width = window.innerWidth
        const height = window.innerHeight
        if (cssStype) {
            if (width > 600) {
                cssStype.innerHTML = (width > height ? horizontalCss : (horizontalCss + verticalCss)) + appendCss
            } else {
                cssStype.innerHTML = horizontalCss + verticalCss + appendCss
            }
        }

        if (backend.isDesktop()) {
            backend.call(undefined, 'win:maximize', false)
            const topBar = document.getElementsByClassName('top-bar')[0] as HTMLElement
            if (topBar) {
                topBar.style.display = 'none'
            }
        }
    }
    if (backend.isMobile()) {
        const styleTag = document.createElement('style')
        styleTag.id = 'mobile-css'
        document.head.appendChild(styleTag)
        updateCss()
        // 屏幕旋转事件处理
        window.addEventListener('resize', () => {
            updateCss()
        })
    }

    // UI 2.0 附加样式
    if (backend.isDesktop()) {
        import('../../assets/css/append/append_new.css').then(() => {
            logger.info('UI 2.0 附加样式加载完成')
        })
    }

    if (option.get('chat_more_blur')) {
        import('../../assets/css/append/append_full_vibrancy.css').then(() => {
            logger.info('完全透明 UI 附加样式加载完成')
        })
    }

    // napcat 插件模式附加样式
    if (import.meta.env.VITE_NAPCAT) {
        import('../../assets/css/append/append_full_vibrancy.css').then(() => {
            logger.info('完全透明 UI 附加样式加载完成')
        })
        import('../../assets/css/append/append_napcat.css').then(() => {
            logger.info('napcat 插件模式附加样式加载完成')
        })
    }

    // 透明 UI 附加样式
    const subVersion = Number(backend.release?.split(' ')?.[1]?.split('.')?.[2] ?? 0)
    if (backend.isDesktop() &&
        (platform == 'darwin' || (platform == 'win32' && subVersion > 22621))) {
        import('../../assets/css/append/append_vibrancy.css').then(() => {
            logger.info('透明 UI 附加样式加载完成')
        })
    }
    if (backend.isDesktop() && platform == 'linux') {
        const gnomeExtInfo = await backend.call(undefined, 'sys:getGnomeExt', true)
        if (gnomeExtInfo) {
            gnomeExtInfo.then((info: any) => {
                if (
                    info['enable-all'] == 'true' ||
                    (info['whitelist'] != undefined &&
                        info['whitelist'].indexOf('stapxs-qq-lite')) > 0
                ) {
                    import(
                        '../../assets/css/append/append_vibrancy.css'
                    ).then(() => {
                        logger.info('透明 UI 附加样式加载完成')
                    })
                    import(
                        '../../assets/css/append/append_linux_vibrancy.css'
                    ).then(() => {
                        logger.info('Linux 透明 UI 附加样式加载完成')
                    })
                }
            })
        }
    }
}

/**
* 初始化快速连接信息
* @param address 地址
* @param port 端口
*/
function setQuickLogin(address: string, port: number) {
    if (login.quickLogin != null)
        login.quickLogin.push({ address: address, port: port })
}

/**
* 检查更新
*/
export function checkUpdate() {
    const repoName = import.meta.env.VITE_APP_REPO_NAME
    // 获取最新的 release 信息
    const packageUrl =
        `https://api.github.com/repos/${repoName}/releases/latest`
    fetch(packageUrl).then((response) => {
        if (response.ok) {
            response.json().then((data) => {
                showUpadteLog(data)
            })
        }
    })
    localStorage.setItem('version', appInfo.version)
}

/**
* 展示更新弹窗
* @param data 更新数据
*/
function showUpadteLog(data: any) {
    const appVersion = appInfo.version // 当前版本
    const cacheVersion = localStorage.getItem('version') // 缓存版本
    // 这儿有两种情况：
    //    如果当前版本小于获取到的版本就是有更新
    //    如果缓存版本小于获取到的版本但是当前版本等于获取到的版本就是更新完成首次启动
    const latestVersion = data.tag_name.substring(1)

    if (semver.lt(appVersion, latestVersion)) {
        // 有更新
        showReleaseLog(data, false)
    }
    if (
        cacheVersion &&
        semver.eq(appVersion, latestVersion) &&
        semver.lt(cacheVersion, latestVersion)
    ) {
        // 更新完成首次启动
        showReleaseLog(data, true)
    }
}
function showReleaseLog(data: any, isUpdated: boolean) {
    const uiStore = useUIStore()
    const { $t } = app.config.globalProperties
    let msg = data.body
    // 处理 title，取开头到下一个 “\r\n” 之间的内容
    const title = msg.split('\r\n')[0].substring(1)
    // 处理 msg，取 “## 更新内容” 到下一个 “##” 之间的内容
    const start = msg.indexOf('## 更新内容\r\n')
    if (start != -1) {
        msg = msg.substring(start + 9)
        const end = msg.indexOf('##')
        if (end != -1) {
            msg = msg.substring(0, end)
        }
    }
    msg = title + '\r\n' + msg
    const info = {
        version:
            (isUpdated ? localStorage.getItem('version') + ' -> ' : '') +
            data.tag_name.substring(1),
        date: data.published_at,
        user: {
            name: data.author.login,
            avatar: data.author.avatar_url,
            url: data.author.html_url,
        },
        message: msg,
        updated: isUpdated,
    }
    const buttonGoUpdate = (!backend.isWeb()) ? [
        {
            text: $t('知道了'),
            fun: () => uiStore.popBoxList.shift(),
        },
        {
            text: $t('下载更新…'),
            master: true,
            fun: () => openLink(data.html_url),
        },
    ] : [
        {
            text: $t('查看…'),
            fun: () => openLink(data.html_url),
        },
        {
            text: $t('刷新页面'),
            master: true,
            fun: () => location.reload(),
        },
    ]
    const popInfo = {
        template: markRaw(UpdatePan),
        templateValue: toRaw(info),
        button: isUpdated ? [
            {
                text: $t('查看…'),
                fun: () => openLink(data.html_url),
            },
            {
                text: $t('知道了'),
                master: true,
                fun: () => {
                    uiStore.popBoxList.shift()
                },
            },
        ] : buttonGoUpdate,
    }
    uiStore.popBoxList.push(popInfo)
}

/**
 * 获取并展示最近5条更新记录
 */
export function showReleaseHistory() {
    const uiStore = useUIStore()
    const { $t } = app.config.globalProperties
    const repoName = import.meta.env.VITE_APP_REPO_NAME
    const packageUrl = `https://api.github.com/repos/${repoName}/releases?per_page=5`

    fetch(packageUrl).then((response) => {
        if (response.ok) {
            response.json().then((dataList: any[]) => {
                // 解析最近5条更新记录
                const releases = dataList.map((data) => {
                    let msg = data.body
                    const title = msg.split('\r\n')[0].substring(1)
                    const start = msg.indexOf('## 更新内容\r\n')
                    if (start != -1) {
                        msg = msg.substring(start + 9)
                        const end = msg.indexOf('##')
                        if (end != -1) {
                            msg = msg.substring(0, end)
                        }
                    }
                    msg = title + '\r\n' + msg

                    return {
                        version: data.tag_name.substring(1),
                        date: data.published_at,
                        user: {
                            name: data.author.login,
                            avatar: data.author.avatar_url,
                            url: data.author.html_url,
                        },
                        message: msg,
                        html_url: data.html_url,
                    }
                })

                const popInfo = {
                    title: $t('更新历史'),
                    template: markRaw(UpdatePan),
                    templateValue: toRaw({ releases }),
                    full: true,
                    button: [
                        {
                            text: $t('关闭'),
                            master: true,
                            fun: () => {
                                uiStore.popBoxList.shift()
                            },
                        },
                    ],
                }
                uiStore.popBoxList.push(popInfo)
            })
        } else {
            new PopInfo().add(
                PopType.ERR,
                $t('获取更新历史失败'),
                false,
            )
        }
    }).catch(() => {
        new PopInfo().add(
            PopType.ERR,
            $t('获取更新历史失败'),
            false,
        )
    })
}

/**
* 显示使用次数弹窗
*/
export function checkOpenTimes() {
    const uiStore = useUIStore()
    if (import.meta.env.DEV) return     // 开发环境不显示
    const { $t } = app.config.globalProperties
    const repoName = import.meta.env.VITE_APP_REPO_NAME
    const times = localStorage.getItem('times')
    if (times != null) {
        const getTimes = Number(times) + 1
        localStorage.setItem('times', getTimes.toString())
        if (getTimes % 20 == 0) {
            // 构建 HTML
            let html =
                '<div style="display:flex;flex-direction:column;padding:10px 5%;align-items:center;">'
            html +=
                '<svg style="height:2rem;fill:var(--color-font);margin-bottom:20px;" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path d="M16 0H144c5.3 0 10.3 2.7 13.3 7.1l81.1 121.6c-49.5 4.1-94 25.6-127.6 58.3L2.7 24.9C-.6 20-.9 13.7 1.9 8.5S10.1 0 16 0zM509.3 24.9L401.2 187.1c-33.5-32.7-78.1-54.2-127.6-58.3L354.7 7.1c3-4.5 8-7.1 13.3-7.1H496c5.9 0 11.3 3.2 14.1 8.5s2.5 11.5-.8 16.4zM432 336c0 97.2-78.8 176-176 176s-176-78.8-176-176s78.8-176 176-176s176 78.8 176 176zM264.4 241.1c-3.4-7-13.3-7-16.8 0l-22.4 45.4c-1.4 2.8-4 4.7-7 5.1L168 298.9c-7.7 1.1-10.7 10.5-5.2 16l36.3 35.4c2.2 2.2 3.2 5.2 2.7 8.3l-8.6 49.9c-1.3 7.6 6.7 13.5 13.6 9.9l44.8-23.6c2.7-1.4 6-1.4 8.7 0l44.8 23.6c6.9 3.6 14.9-2.2 13.6-9.9l-8.6-49.9c-.5-3 .5-6.1 2.7-8.3l36.3-35.4c5.6-5.4 2.5-14.8-5.2-16l-50.1-7.3c-3-.4-5.7-2.4-7-5.1l-22.4-45.4z"/></svg>'
            html += `<span>${$t('好耶！Stapxs QQ Lite 已经被打开 {times} 次了！', { times: getTimes })}</span>`
            html += `<span>${$t('真的不去点个 star 吗 ……')}</span>`
            html += '</div>'
            const popInfo = {
                title: $t('好耶'),
                svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 576 512"><path d="M316.9 18C311.6 7 300.4 0 288.1 0s-23.4 7-28.8 18L195 150.3 51.4 171.5c-12 1.8-22 10.2-25.7 21.7s-.7 24.2 7.9 32.7L137.8 329 113.2 474.7c-2 12 3 24.2 12.9 31.3s23 8 33.8 2.3l128.3-68.5 128.3 68.5c10.8 5.7 23.9 4.9 33.8-2.3s14.9-19.3 12.9-31.3L438.5 329 542.7 225.9c8.6-8.5 11.7-21.2 7.9-32.7s-13.7-19.9-25.7-21.7L381.2 150.3 316.9 18z"/></svg>',
                html: html,
                button: [
                    {
                        text: $t('不要'),
                        fun: () => {
                            uiStore.popBoxList.shift()
                        },
                    },
                    {
                        text: $t('好喔'),
                        master: true,
                        fun: () => {
                            openLink(
                                `https://github.com/${repoName}`,
                            )
                            uiStore.popBoxList.shift()
                        },
                    },
                ],
            }
            uiStore.popBoxList.push(popInfo)
        }
    } else {
        localStorage.setItem('times', '1')
    }
    // 使用引导
    const guide = localStorage.getItem('guide')
    const guideVersion = 1
    if (guide != guideVersion.toString()) {
        // 首次打开，显示首次打开引导信息
        const popInfo: (typeof uiStore.popBoxList)[number] = {
            template: markRaw(WelPan),
            allowClose: false,
            button: [],
        }
        uiStore.popBoxList.push(popInfo)
        localStorage.setItem('guide', guideVersion.toString())
    }
}

/**
* 显示全局公告弹窗
*/
export function checkNotice() {
    const uiStore = useUIStore()
    const url = 'notice_local.json'
    const version = 3
    const fetchData = {
        time: new Date().getTime().toString(),
    } as Record<string, string>
    fetch(url + '?' + new URLSearchParams(fetchData).toString())
        .then(async (response) => {
            if (!response.ok) return null
            const contentType = response.headers.get('content-type') ?? ''
            if (!contentType.includes('json')) return null
            return response.json() as Promise<unknown>
        })
        .then((data) => {
            if (!Array.isArray(data)) return
            // 获取已显示过的公告 ID
            let noticeShow = [] as number[]
            const showId = localStorage.getItem('notice_show')
            if (showId) {
                noticeShow = showId.split(',').map((id: string) => parseInt(id))
            }
            // 解析公告列表
            data.forEach((notice: any) => {
                if (notice.version == version && (notice.client == import.meta.env.VITE_APP_CLIENT_TAG || notice.client == 'all')) {
                    const noticeBody = notice as NoticeBodyV3
                    // 当前时间戳（毫秒）
                    const now = new Date().getTime()
                    noticeBody.show_date.forEach((dateInterval: number[]) => {
                        if (dateInterval.length == 2) {
                            // 判断是否在时间区间内
                            if (now >= dateInterval[0] && now <= dateInterval[1]) {
                                noticeBody.is_show = true
                            }
                        }
                    })
                    if (noticeBody.is_important == true || (noticeBody.is_show && noticeBody.id && noticeShow.indexOf(noticeBody.id) < 0)) {
                        // 加载公告弹窗列表
                        for (let i = 0; i < noticeBody.pops.length; i++) {
                            // 添加弹窗
                            const info = noticeBody.pops[i]
                            let popInfo: typeof uiStore.popBoxList[number] | null = null
                            const button = [
                                {
                                    text:
                                        /* eslint-disable */
                                        noticeBody.pops.length > 1 && i != noticeBody.pops.length - 1 ?
                                            app.config.globalProperties.$t('继续') :
                                            (info.button_text ? info.button_text : app.config.globalProperties.$t('确定')),
                                    /* eslint-enable */
                                    master: true,
                                    fun: () => {
                                        // 添加已读记录
                                        if (noticeShow.indexOf(noticeBody.id) < 0 && !noticeBody.is_important) {
                                            noticeShow.push(noticeBody.id)
                                        }
                                        localStorage.setItem(
                                            'notice_show',
                                            noticeShow.toString(),
                                        )
                                        // 关闭弹窗
                                        uiStore.popBoxList.shift()
                                    },
                                },
                            ]
                            if (info.link_url) {
                                button.unshift({
                                    text: app.config.globalProperties.$t('打开…'),
                                    master: false,
                                    fun: () => {
                                        if (info.link_url) {
                                            openLink(info.link_url)
                                        }
                                    }
                                })
                            }
                            if (info.html) {
                                popInfo = {
                                    title: info.title,
                                    html: info.html,
                                    button: button
                                }
                            } else if (info.template) {
                                popInfo = {
                                    title: info.title,
                                    template: markRaw(defineAsyncComponent(
                                        () => import(`../../components/notice-component/${info.template}.vue`),
                                    )),
                                    templateValue: markRaw(info.template_data ? info.template_data : {}),
                                    button: button
                                }
                            } else {
                                logger.error(null, '未知的公告类型')
                            }
                            if (popInfo) {
                                uiStore.popBoxList.push(popInfo)
                            }
                        }
                    }
                }
            })
        })
        .catch(() => {
            // 本地开发没有公告配置时静默跳过
        })
}

/**
* TODO：后端代理请求模式（暂未使用）
* @param type 请求类型
* @param url 地址
* @param cookies Cookies
* @param data 数据
*/
export function BackendRequest(type: 'GET' | 'POST', url: string,
    cookies: string[], data: any = undefined) {
    backend.call(undefined, 'sys:requestHttp', false, {
        type: type,
        url: url,
        cookies: JSON.stringify(cookies),
        data: data,
    })
}

/**
* 加载数据解析映射表（JSON Path）
* @param name 配置名称
* @returns 映射表
*/
export function loadJsonMap(name: string) {
    let msgPath = undefined as { [key: string]: any } | undefined
    if (name !== undefined) {
        try {
            const msgPathList = import.meta.glob(
                '../../assets/pathMap/*.yaml', { eager: true })
            const msgPathKey = Object.keys(msgPathList).find((key) => {
                return key.includes(name)
            })
            if (msgPathKey) {
                msgPath = (msgPathList[msgPathKey] as { default: typeof msgPath }).default
            }
            if (msgPath) {
                logger.system('开发者，请稍等一下（翻找），正在为阁下加载 ' + msgPath.name + ' 的服务映射表。')
                if (msgPath.redirect) {
                    // eslint-disable-next-line
                    const newMsgPathKey = Object.keys(msgPathList).find((key) => {
                        return key.includes(msgPath?.redirect)
                    })
                    let newMsgPath = undefined as
                        { [key: string]: any } | undefined
                    if (newMsgPathKey) {
                        newMsgPath = (msgPathList[newMsgPathKey] as { default: typeof msgPath }).default
                    }
                    // 合并映射表
                    if (newMsgPath) {
                        msgPath = {
                            ...newMsgPath,
                            ...msgPath,
                            name: msgPath.name,
                        }
                    }
                    logger.system('非常抱歉开发者，已帮阁下将映射表重定向加载为 ：' + msgPath?.name + ' （慌张）')
                }
            } else {
                logger.system('开发者，没有找到你需要的映射表……')
            }
            const authStore = useAuthStore()
            authStore.jsonMap = msgPath
        } catch (ex) {
            logger.system('很抱歉开发者，映射表加载失败 ……' + ex)
        }
    }
    return msgPath
}
