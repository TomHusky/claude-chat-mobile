# ClaudeCopilot Mobile

[ClaudeCopilot](../claude-chat) 插件的移动端：在手机上查看会话、批准授权、切换模型。

```
claude-chat-mobile/
├── web/index.html   移动端页面（单文件，无构建步骤）
└── android/         Android 外壳：全屏 WebView，构建时把 web/ 打进 APK
```

> 目前页面是静态原型，会话、用量、授权请求都是写死的示例数据，还没连上电脑上的插件。

## 页面

三屏，用地址后的 `#` 切换：会话列表（`#home`）、对话（`#chat`）、等你授权（`#approve`）。

- 对话：一轮回答结束后，思考和工具调用自动折叠成「已执行 N 步」，只显示结果；回复中可排队下一条消息
- 切换模型：列表与插件一致（默认 / Fable / Opus / Sonnet / Haiku），带历史版本的系列可进入二级列表选版本
- 授权：允许 / 拒绝 / 本会话总是允许，可撤回

本地预览：

```bash
cd web && python3 -m http.server 5173
# 电脑打开 http://127.0.0.1:5173 ，同一局域网的手机打开 http://电脑IP:5173
```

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
- 允许明文 http：用于 `devUrl` 调试，以及之后直连电脑上插件的局域网服务

## 待做

- 插件侧开放服务（会话列表、实时回复、授权转发、切换模型、发消息），配对用二维码 + 令牌
- 页面接入真实数据
- 「等你授权」推到 Android 系统通知
- 图片：选图、消息内显示、全屏查看
