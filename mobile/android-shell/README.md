# Android WebView 封装

该封装直接加载 `mobile/uni-app/hybrid/html/console.html`，数据保存在 Android WebView 的 IndexedDB 中。

构建前需要：

1. 安装 Android SDK 35 和 Build Tools 35.0.0。
2. 安装 Gradle 8.10.2。
3. 设置签名环境变量 `XYZW_ANDROID_KEYSTORE`、`XYZW_ANDROID_KEYSTORE_PASS`、
   `XYZW_ANDROID_KEY_ALIAS`、`XYZW_ANDROID_KEY_PASS`。
4. 在仓库根目录执行 `powershell -File .\scripts\build-android-apk.ps1`。

该封装使用本地签名，不需要 HBuilderX 登录。正式上架或需要 DCloud 原生能力时，可改用
`mobile/uni-app` 通过 HBuilderX 云打包。Android 系统可能在应用进入后台后暂停 WebView，
长期自动任务应保持应用在前台。
