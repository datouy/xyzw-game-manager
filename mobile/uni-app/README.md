# XYZW 游戏助手（uni-app）

这是项目的主移动端工程，使用 Vue 3、`manifest.json` 和 `pages.json`。应用主页通过本地 `web-view` 加载现有离线控制台，避免把任务协议和账号逻辑维护两份。当前正式 Android APK 由 `npm run package:android` 结合本工程的 `hybrid/html` 与 `mobile/android-shell` 原生桥接层构建，不需要 HBuilderX 登录。

## 能力

- Android 本地导入 bin，转换 Token 并验证角色。
- Android 上账号、Token 与续签 bin 通过 Android Keystore 加密保存，任务方案和执行状态保存在应用本机。
- 直接连接游戏 WebSocket 执行现有日常、月度、俱乐部、咸将塔、挂机与功法任务。
- 同一份源码可继续发行 H5；微信小程序发行时需把 `web-view` 页面替换为原生页面，因为小程序 WebView 不能加载 App 内置 HTML。
- Android 正式 Release 会先编译并同步本工程的移动端资源，再由 `mobile/android-shell` 注入 Android Keystore 凭证仓库、前台服务、开机恢复和本地资源服务，共享玩法功能中心、协议保护和后台任务代码。

## 限制

- Android 端不支持 Windows 微信抓号、证书安装或系统代理，这些能力只在网页端/EXE 中提供。
- 系统将 App 切到后台后可能暂停 WebView；命令执行期间请保持应用在前台。
- 账号数据只存在当前安装内，卸载应用会清除数据。

## 本地构建

在仓库根目录运行：

```powershell
npm run build:mobile-web
```

在仓库根目录运行下面命令即可构建并签名当前 Android 正式包：

```powershell
npm run package:android
```

该命令会先执行 `npm run build:mobile-web`，再由 Android SDK 35、Build Tools 35.0.0 和 Gradle 8.10.2 构建、对齐并签名 APK。正式包名为 `com.datouy.xyzwgame`，使用仓库对应的 release 证书。`mobile/android-shell` 是 Android 原生桥接层，负责当前 `web-view` 无法自行完成的 Keystore 加密、前台后台服务与系统恢复；如果改用 HBuilderX 云打包，需要先把这些能力移植为 uni-app 原生插件，否则不能直接替换当前正式包。

当前功能完成度和未验证协议见仓库中的 [功能完成度与协议证据审计](../../docs/FEATURE-STATUS-AUDIT.md)。
