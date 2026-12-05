# XYZW 游戏管理助手

一个运行在 Windows 本机的《咸鱼之王》多账号管理控制台。项目通过游戏 WebSocket 协议读取角色状态、执行日常任务、维护挂机与盐罐，并提供抓号、bin 转 Token、Token 管理和协议测试工具。

账号和 Token 只保存在本机浏览器与本地文件中，项目不包含任何真实账号凭证。

## 功能模块

### 账号与角色

- PC 微信小游戏抓号，自动拦截 `login/authuser` 请求并保存 bin。
- bin 转 Token，并连接游戏服务器验证角色。
- Token 导入、清理、改名、去重和账号切换。
- 控制台展示角色名称、区服、等级、战力、金币、钻石、关卡、阵容和挂机状态。
- 支持多账号串行执行，避免同一角色并发连接。

### 日常任务

- 自定义每日任务：分享、好友赠币、免费招募、挂机领取、点金、宝箱、黑市、竞技场和盐罐奖励。
- 执行后自动领取已满足条件的单项任务、日活跃和周活跃奖励。
- 黑市按价格或折扣规则自动购买，并可使用免费刷新。
- 福利签到、每日特惠、尊享福利卡、邮件附件和学习答题。

### 俱乐部

- 俱乐部每日签到，已签到或未加入俱乐部时安全跳过。
- 俱乐部 BOSS 每天只补足两次免费挑战，不购买额外次数。

### 咸将塔与怪异咸将塔

- 普通咸将塔先领取卡住的塔段奖励，再消耗当前体力连续挑战。
- 怪异咸将塔实时读取周常开放状态；关闭时跳过，开放时自动准备战斗、挑战并领取塔段奖励。
- 控制台首页同步显示怪异塔开放状态、当前层数和剩余体力。

### 日常维护

独立的“功法 / 挂机加钟 / 盐罐重置”任务包含：

- 功法探索奖励领取，并在奖励领取后重新开始计时。
- 主挂机奖励领取，自动补足到四位好友加钟。
- 盐罐机器人停止后重新启动，重置盐罐剩余时间。

### 协议与推送

- BON 二进制编解码和 `x` 通道加密。
- WebSocket 心跳、请求响应配对、无回执命令和主动状态推送处理。
- 针对 `syncresp`、`evotowerinforesp` 等特殊回执做兼容。
- 对“操作太快”等服务器限速响应进行退避重试。
- 页面内提供消息测试，可直接发送游戏命令并查看服务器返回。

## 架构

```mermaid
flowchart LR
  A[浏览器控制台] --> B[本地 HTTP 服务 serve.mjs]
  A --> C[xyzw-proto.js]
  C --> D[游戏 WebSocket]
  B --> E[抓号证书与 MITM 代理]
  E --> F[bin]
  F --> G[bin-tool.mjs]
  G --> C
  H[salt-daemon.mjs] --> C
  I[Vue 源码] --> J[Vite 构建]
  J --> A
```

## 环境要求

- Windows 10/11
- Node.js 18 或更高版本
- npm
- 用于抓号时，需要允许安装本机根证书并临时切换系统代理

## 快速启动

### Windows 免安装版

新手用户可前往 `Releases` 下载 `xyzw-game-manager-v1.0.0-windows.zip`：

1. 完整解压 ZIP。
2. 双击 `启动服务.bat`。
3. 浏览器会自动打开 `http://127.0.0.1:8123/`。

便携包已内置 Node，不需要安装开发环境。抓号功能仍需要按“抓包与登录说明”安装本地安全证书。

GitHub Packages 安装方式：

```powershell
npm install @datouy/xyzw-game-manager --registry=https://npm.pkg.github.com
npx xyzw-game-manager --port 8123
```

安装 GitHub Package 时，npm 需要具有 `read:packages` 权限的 GitHub Token。也可以直接克隆仓库使用下方源码启动方式。

包发布由 `.github/workflows/publish-package.yml` 在 Release 发布或手动触发时完成。

1. 安装前端依赖并构建：

```powershell
cd xyzw-build
npm install
npm run build
cd ..
```

2. 启动本地服务：

```powershell
node serve.mjs --port 8123
```

也可以双击 `启动服务.bat`。服务默认监听：

```text
http://127.0.0.1:8123/
```

3. 打开控制台后导入账号：

- 使用 `/capture.html` 抓取当前微信小游戏账号。
- 使用 `/bin-login.html` 导入已有 bin。
- 使用 `/clean-tokens.html` 清理错误 Token 和重复角色。
- 在 `/tokens` 中查看、选择和删除角色 Token。

## 控制台页面

| 页面 | 地址 | 用途 |
| --- | --- | --- |
| 控制台首页 | `/admin/dashboard` | 角色概览、快捷任务、运行日志 |
| Token 管理 | `/tokens` | 管理角色账号 |
| 任务管理 | `/admin/daily-tasks` | 日常、俱乐部、爬塔、维护等自动化 |
| 消息测试 | `/admin/message-test` | 发送游戏命令并查看回包 |
| 抓号 | `/capture.html` | 一键开启本地抓号代理 |
| bin 登录 | `/bin-login.html` | bin 转 Token 并验证 |
| Token 清理 | `/clean-tokens.html` | 删除无效 Token、按角色去重 |
| 批量续期 | `/xyzw-batch.html` | 批量盐罐续期 |

## 命令行工具

### bin 转 Token

```powershell
node bin-tool.mjs account.bin
node bin-tool.mjs account.bin --save tokens.json
node bin-tool.mjs account.bin --print-token --no-verify
```

参数说明：

| 参数 | 说明 |
| --- | --- |
| `--save <file>` | 将转换结果写入 JSON |
| `--print-token` | 输出完整 Token |
| `--no-verify` | 只转换，不连接 WebSocket 验证 |
| `--url <url>` | 覆盖登录接口地址，便于调试 |

### 盐罐守护

```powershell
node salt-daemon.mjs --once
node salt-daemon.mjs --dry
node salt-daemon.mjs --interval 30 --threshold 30
```

盐罐守护只发送 `role_getroleinfo` 和 `bottlehelper_start`，不会主动停止或领取盐罐。常驻运行时也可双击 `启动盐罐守护.bat`。

## 开发

前端源码位于 `xyzw-build/frontend`，核心任务与协议代码位于：

- `xyzw-build/frontend/src/admin/lib/game.js`：角色、日常、俱乐部、爬塔、维护任务。
- `xyzw-build/xyzw-proto.js`：BON、加密、Agent 和实验性协议任务。
- `xyzw-build/xyzw-inject.js`：注入式首页控制台。
- `serve.mjs`：静态服务、SPA 路由和抓号 API。
- `salt-daemon.mjs`：独立盐罐守护。

开发模式：

```powershell
cd xyzw-build
npm run dev
```

Vite 开发服务器使用 `5173` 端口，并将 `/api` 代理到 `127.0.0.1:8123`。

生产构建：

```powershell
cd xyzw-build
npm run build
```

构建会生成 `.vue-dist`，随后部署脚本把页面和 Vue 资源复制到 `xyzw-build` 的静态目录。

## 目录结构

```text
.
├─ serve.mjs                    # 本地 HTTP 服务和抓号 API
├─ bin-tool.mjs                 # bin 转 Token
├─ salt-daemon.mjs              # 盐罐守护
├─ 启动服务.bat
├─ 启动盐罐守护.bat
├─ _capture/                    # 抓号代理、证书与本地抓号工具
└─ xyzw-build/
   ├─ frontend/                 # Vue 控制台源码
   ├─ assets/                   # 已部署静态资源
   ├─ xyzw-proto.js             # 游戏协议客户端
   ├─ xyzw-inject.js            # 注入式首页控制台
   ├─ answer.json               # 本地答题题库
   └─ scripts/deploy-vue.mjs    # 构建后部署脚本
```

## 本地数据与安全

以下内容属于本机运行数据，不应提交到 Git：

- `_capture/accounts.json`
- `_capture/bins/`
- `_capture/testbins/`
- `xyzw-build/_bins/`
- 所有 `.bin`、运行日志和浏览器中的 Token

Token 可以直接登录游戏角色。导出、分享仓库或截图前，应确认没有包含 Token、角色 ID、Cookie、证书私钥或抓包请求体。

抓号模式会修改当前 Windows 用户的系统代理并安装本地根证书。停止抓号后应确认代理已恢复；不再使用时可通过证书清理命令移除本地根证书。

## 更多说明

- [抓包与登录说明](抓包与登录说明.md)
- [盐罐续期说明](盐罐续期说明.md)
