# 网页倍速助手 (Stealth Speed Controller)

专为容易在改倍速时自动暂停的视频 / 学习网页设计的浏览器扩展（Chrome / Edge Manifest V3）。

## 为什么普通倍速插件一改倍速就会暂停？

大多数学习网页使用以下几种前端检测手段：
1. **监听 `ratechange` 事件**：一旦视频倍速变化，立刻调用 `video.pause()` 或弹窗警告。
2. **定时轮询 `video.playbackRate`**：每隔几百毫秒检查 `video.playbackRate !== 1`，发现异常就暂停并重置为 `1`。
3. **失焦 / 切屏检测**：点击普通插件图标弹窗时，网页触发 `window.blur` 或 `visibilitychange`，导致视频立刻暂停。
4. **嵌套 `iframe` / 封闭 Shadow DOM**：视频藏在跨域 `iframe` 或 Shadow DOM 里，普通插件无法提前注入拦截。

## 本插件的解决方式

- **页面加载前注入 (`document_start` + `world: "MAIN"`)**：在网页脚本执行之前接管 `HTMLMediaElement.prototype.playbackRate`、`defaultPlaybackRate`、`currentTime`、`fastSeek`、`pause`、`load`、`onratechange` 及 `EventTarget.prototype.addEventListener`。
- **隐身倍速模式**：真实播放使用你设定的倍速，但向网页代码始终伪装返回 `1.0x`，并拦截 `ratechange` 事件和网页强制把倍速改回 `1.0` 的操作。
- **防强制回退进度 (`currentTime` / `fastSeek` / 同源 `load`)**：拦截网页防快进/防拖动脚本把播放进度往回拉的操作，同时保留用户手动拖动进度条与自然切下一集的能力。
- **防失焦 / 切屏暂停**：拦截窗口级 `blur`、`visibilitychange`、`pagehide`，并伪装 `document.hidden === false` 与 `document.hasFocus() === true`（不会影响输入框正常失焦）。
- **防脚本自动暂停（智能区分手动操作）**：拦截非用户手动点击/按键触发的 `video.pause()`；你手动点击播放器的暂停按钮或按空格依然可以正常暂停。
- **支持全框架与 Shadow DOM**：自动穿透 `iframe`（含跨域）以及 `open`/`closed` Shadow DOM。
- **页内快捷键（无需点击弹窗、不触发失焦）**：
  - `Alt + ]`：加速 `+0.25x`
  - `Alt + [`：减速 `-0.25x`
  - `Alt + \`：恢复 `1.0x`
  - `Alt + P`：开关“强制防自动暂停”

## 安装方法（Chrome / Edge）

1. 打开浏览器扩展管理页：
   - Chrome：地址栏输入 `chrome://extensions`
   - Edge：地址栏输入 `edge://extensions`
2. 打开右上角（或左侧）的 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择本文件夹（`stealth-speed-extension`）。
4. **重要**：安装后请**刷新**你的学习网页（这样插件的 `document_start` 钩子才能在网页脚本之前生效）。

## 使用建议与排查

1. 先刷新目标学习网页，再打开插件选择倍速（或直接按 `Alt + ]`）。
2. 如果网页依然会自动暂停：
   - 打开插件面板中的 **强制防自动暂停** 开关。
   - 若仍暂停，开启 **控制台调试日志**，按 `F12` 打开 Console 面板，改一次倍速即可看到究竟是哪一行网页代码调用了 `pause()`，方便针对性适配。
3. **注意事项**：本插件仅作用于浏览器本地播放控制，不篡改服务端学时/心跳数据。如果目标平台在**服务器端**严格校验真实观看时长（例如强制记录实际停留分钟数），加快倍速后可能需要等待足够时长才能记为完成，请遵守所在平台的相关规定。
