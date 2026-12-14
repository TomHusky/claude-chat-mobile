# ClaudeCopilot Mobile

Claude Code 的手机端：用 SSH 登录运行 Claude Code 的电脑或服务器，直接在手机上使用远端的 claude——看会话、实时看回复、批准授权、回答提问、切换模型和权限模式。不依赖 VS Code，也不需要在远端装任何额外的东西，只要能 SSH 登录、装了 claude。

```
claude-chat-mobile/
├── web/              手机端页面（无构建步骤）
│   ├── index.html    结构与样式
│   ├── native.js     与 SSH 层的通道（APP 里是原生 JSch，浏览器调试时是 dev/server.js）
│   ├── remote.js     远端脚本：列项目、列会话、读历史；transcript 解析
│   ├── claude.js     驱动远端 claude 进程（stream-json 控制协议，与 Claude Agent SDK 相同）
│   ├── app.js        SSH 连接、项目与会话列表、进程管理、路由
│   └── chat.js       对话渲染、输入框、底部弹层（模型 / 权限模式 / 授权 / 提问 / 项目）
├── android/          Android 外壳：全屏 WebView + 原生 SSH 层（SshBridge.kt，JSch）
└── dev/server.js     浏览器调试服务：托管页面，并在本机执行命令来模拟 SSH 层
```

## 工作方式

- **连接**：填主机、端口、用户名、密码（或私钥）。手机需要能访问到这台机器，不在同一网络时用 VPN / Tailscale 等。主机指纹第一次连接时记下，之后指纹变了会拒绝连接并提示，确认是自己的机器重装后可以选择信任新指纹。
- **中转（可选）**：要用的机器只能从这台电脑访问时（比如电脑上虚拟机的 `127.0.0.1:52337`），在连接页展开「经由这台电脑再连接」，粘贴在电脑终端里能免密登录的那条 ssh 命令（如 `ssh -p 52337 -i ~/key -o UserKnownHostsFile=~/known_hosts user@127.0.0.1`）。之后所有远端命令都由电脑再用 ssh 转一次，claude 和会话都在跳过去的机器上，私钥留在电脑上。解析规则与 ClaudeCopilot 插件的「SSH 主机」设置一致；`ProxyCommand` 等会在电脑上执行命令的选项不接受。
- **运行 claude**：先加载远端的登录环境（读取 shell 配置里的 PATH），再在所选目录里启动 `claude --input-format stream-json --output-format stream-json --permission-prompt-tool stdio …`，和 Claude Agent SDK 用的是同一套协议。新会话用 `--session-id` 指定 id，继续旧会话用 `--resume`。
- **项目与会话**：直接读远端的 `~/.claude/projects`（或 `$CLAUDE_CONFIG_DIR`）。项目列表取自 transcript 里记录的工作目录，会话标题按「自定义标题 > AI 标题 > 第一条提问」。和电脑上终端、VS Code 里用的是同一份会话记录，所以手机上能看到、也能接着它们聊。
- **进程**：每个在手机上发过消息的会话各占一个远端 claude 进程，最多保留 4 个，多了按最久未用回收空闲的；断开连接时全部结束。
- **断线**：SSH 断了会自动重连，并重新读取当前会话。

> 注意：同一个会话不要同时在手机和电脑上发消息，两个 claude 进程同时写一个会话会互相打架。

## 页面

- **会话列表**：大标题是当前项目（点开可切换项目或输入其他目录）；可搜索；每条带最后一段回复的预览，按进行中 / 今天 / 昨天 / 更早分组，等你授权的排在最前；右下角新建会话；右上角切换深色 / 浅色（纸张）主题
- **对话**：一轮回答结束后，思考和工具调用自动折叠成「已执行 N 步」，只显示结果，点开可看过程；回复中显示「执行中 · 当前步骤」；可排队下一条消息，空输入时按钮是停止
- **授权**：Claude 请求运行命令、修改文件等时从底部弹出，显示命令或改动预览（长命令默认折叠），可允许或拒绝；勾选「以后不再询问」时把这条命令涉及的规则一起记住（管道里每段命令各一条）；右上角 × 稍后处理
- **提问**：AskUserQuestion 弹出选项，支持多选和自己填写
- **模型与权限模式**：列表与 ClaudeCopilot 插件一致，带历史版本的模型可进入二级列表选版本；对正在运行的会话立即生效

## 浏览器调试

```bash
node dev/server.js        # 需要 node；默认端口 5173
```

浏览器打开 http://127.0.0.1:5173 ，主机、用户名、密码随便填（密码填 `wrong` 可模拟登录失败）。所有命令都在本机执行，相当于「SSH 到本机」，用的是本机的 claude 和会话记录。

## Android

### 环境

- JDK 17 或以上
- Android SDK（compileSdk 35）
- Gradle 8.11+，或直接用 Android Studio 打开

版本：AGP 8.7.3、Kotlin 2.1.0、minSdk 26（Android 8.0）、targetSdk 35。

### 打包

仓库里没有提交 `gradle-wrapper.jar`，两种方式任选：

- **Android Studio**：File → Open 选 `android/` 目录，同步完成后 Build → Build APK(s)。
- **命令行**：先在 `android/` 下执行一次 `gradle wrapper --gradle-version 8.11.1` 生成 wrapper，然后：

  ```bash
  ./gradlew assembleDebug      # app/build/outputs/apk/debug/app-debug.apk
  ./gradlew assembleRelease    # app/build/outputs/apk/release/app-release.apk（用 debug 证书签名，自用侧载）
  ```

装到手机：`adb install -r app/build/outputs/apk/debug/app-debug.apk`

### 调试：直接加载电脑上的页面

改页面不想每次重新打包时，让 APP 加载电脑上起的页面服务：

```bash
./gradlew assembleDebug -PdevUrl=http://192.168.x.x:5173/
```

之后改完页面，在 APP 里杀掉重开即可看到新内容。不传 `devUrl` 时加载打包进 APK 的页面。

### 已处理的细节

- 全面屏：状态栏、导航栏、刘海、软键盘占用的区域都让出来，输入框不会被键盘挡住
- 返回键：先在页面内后退，退到头才退出 APP
- 旋转屏幕、切换深浅色不重建页面
- 页面里的外链交给系统浏览器打开
- 启动背景色与页面一致，不闪白；桌面图标沿用插件的放射图标（自适应图标）
- 允许明文 http：只用于 `devUrl` 调试（加载电脑上的页面）
- SSH 在原生层完成（`SshBridge.kt`，[JSch](https://github.com/mwiede/jsch) 0.2.20），通过 `window.CCMNative` 提供给页面；密码登录同时支持 keyboard-interactive（macOS 默认方式）
- 设置了 WebChromeClient，页面里的确认框（断开连接、绕过权限）能正常弹出
- 后台保持连接：连接期间开着前台服务（`KeepAliveService.kt`，常驻通知显示连接和回复状态），持有 CPU 唤醒锁和 Wi-Fi 锁；第一次连接时申请通知权限、忽略电池优化。APP 在后台时，claude 请求授权或回复完成会弹系统通知；回到前台时先探测连接，断了就自动重连

## 待做

- 网络切换（Wi-Fi ↔ 移动网络、VPN 重连）时 SSH 必断，远端 claude 随之退出、正在回复的这一轮丢失（会话本身能 --resume 接着聊）；要彻底解决需在远端脱离 SSH 运行 claude、重连后接回输出
- 密码改存 Android Keystore 加密（目前存在 APP 私有存储里）
- 图片：选图、消息内显示、全屏查看
- 用量（5 小时 / 本周额度）
