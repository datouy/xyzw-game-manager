# Android 原生后台封装

该封装加载 `mobile/uni-app/hybrid/html/console.html` 作为可见控制台，并使用独立的
`scheduler.html` 调度页面承载后台任务。账号、续签 bin、任务设置、调度队列、健康历史和
协议指纹保存在应用私有目录，由 Android Keystore 中的 AES-GCM 密钥加密。

## 后台行为

- `SchedulerService` 是 `dataSync` 前台服务，不依赖控制台页面的 `window.setTimeout`。
- 用户启用后台后，服务状态会持久化；开机或应用升级时只恢复用户已启用的服务。
- 页面提交的设置、执行、重试和协议解除命令先进入原生队列。命令被领取后保持
  `processing`，只有最终结果写入后才从队列移除；调度页面崩溃不会把命令当作已完成。
- 重复的 action 和 payload 会在同一个队列锁内检测，避免同一游戏写操作重复入队。
- 结果未知的历史命令不会自动重跑，以免重复执行真实游戏操作。
- Android 8 及以上会在调度 WebView 渲染进程崩溃后重建页面；已停止的服务不会被重建回调复活。
- 状态损坏、启动失败和命令队列异常会直接显示错误，不会伪装成空状态或可用状态。
- 最低支持 API 23。API 23 不识别网络安全配置，因此只在该版本允许本机回环 HTTP；
  API 24 及以上默认禁止明文流量，并只对 `127.0.0.1` 放行。页面 CSP 仍只允许本机脚本、
  官方 HTTPS/WSS 游戏端点和 HTTPS 图片。

Android 15 对 `dataSync` 前台服务有时限。系统回收、强制停止、厂商省电策略或用户撤销
通知权限都可能终止后台任务，因此这里不承诺无限期常驻。重新打开应用后可以查看状态并
恢复用户已启用的服务。

当前构建没有连接 Android 真机或模拟器，所以 APK 已完成编译、静态检查、Manifest、资源、
DEX 和签名核对，但尚未在 Android 6.0 或其他系统版本上实际运行。

## 账号与备份

- 账号、Token 和续签 bin 使用 Android Keystore 加密；旧版 localStorage / IndexedDB
  明文数据只在安全写入并回读校验成功后迁移和清理。
- “个人设置”支持导出和导入 JSON 备份。导入会校验格式、版本、账号标识和 bin 内容，
  支持合并或覆盖、按角色去重、导入前快照、失败自动回滚和手动撤销。
- 备份文件包含登录凭证，必须由用户妥善保管，不能作为普通日志或附件公开。

## 当前安全边界

玩法功能中心是只读页面。后台免费活动任务只在任务已开启、商品价格明确为 `0`，并且
领取后回读复核成功时执行。主线自动推图、资源自动消费、盐场报名/战斗/结算、钓鱼和黑市
商品目录、盐罐前三次加速以及没有可靠协议样本的限时活动继续保持禁用。

构建前需要：

1. 安装 Android SDK 35 和 Build Tools 35.0.0。
2. 安装 Gradle 8.10.2。
3. 设置签名环境变量 `XYZW_ANDROID_KEYSTORE`、`XYZW_ANDROID_KEYSTORE_PASS`、
   `XYZW_ANDROID_KEY_ALIAS`、`XYZW_ANDROID_KEY_PASS`。
4. 在仓库根目录执行 `powershell -File .\scripts\build-android-apk.ps1`。

该封装使用本地签名，不需要 HBuilderX 登录。正式上架或需要 DCloud 原生能力时，可改用
`mobile/uni-app` 通过 HBuilderX 云打包。修改前端后必须先执行 `npm run build:mobile-web`，
再执行 Gradle 构建，确保 APK 内置的是最新控制台和调度页面。
