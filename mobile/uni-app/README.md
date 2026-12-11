# XYZW 游戏助手（uni-app）

这是项目的主移动端工程，使用 Vue 3、`manifest.json` 和 `pages.json`。应用主页通过本地 `web-view` 加载现有离线控制台，避免把任务协议和账号逻辑维护两份。`mobile/android-shell` 只是当前本地 APK 的 WebView 封装，不是另一套原生业务实现。

## 能力

- Android 本地导入 bin，转换 Token 并验证角色。
- 账号、Token 和任务方案保存在应用 WebView 本地存储。
- 直接连接游戏 WebSocket 执行现有日常、月度、俱乐部、咸将塔、挂机与功法任务。
- 同一份源码可继续发行 H5；微信小程序发行时需把 `web-view` 页面替换为原生页面，因为小程序 WebView 不能加载 App 内置 HTML。
- Android 当前 Release 通过仓库内的封装层打包同一份 `hybrid/html`，共享玩法功能中心、协议保护和后台任务代码。

## 限制

- Android 端不支持 Windows 微信抓号、证书安装或系统代理，这些能力只在网页端/EXE 中提供。
- 系统将 App 切到后台后可能暂停 WebView；命令执行期间请保持应用在前台。
- 账号数据只存在当前安装内，卸载应用会清除数据。

## 本地构建

在仓库根目录运行：

```powershell
npm run build:mobile-web
```

仓库还提供无需 HBuilderX 登录的 Android WebView 封装：设置 Android SDK、Gradle 和签名环境变量后运行 `npm run package:android`。它会直接打包 `hybrid/html` 中的同一套控制台，并使用独立 release 证书签名。

如需 DCloud 原生 uni-app 包，使用 HBuilderX 打开 `mobile/uni-app`，选择“发行 → 原生 App 云打包”。本地构建脚本会把同一套控制台和 bin 导入页放到 `hybrid/html`。

当前功能完成度和未验证协议见仓库中的 [功能完成度与协议证据审计](../../docs/FEATURE-STATUS-AUDIT.md)。
