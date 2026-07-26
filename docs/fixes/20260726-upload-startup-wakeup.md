# 开始上传后必须刷新页面：uploader 未被主动唤醒

- 日期：2026-07-26　状态：已修复
- 缺陷类型：启动协议 / 内容脚本状态同步

## 现象

在番茄小说章节管理页选中本地章节，点击 popup 的「开始上传」后，页面没有开始执行上传；手动刷新当前页面后，上传才开始。

## 复现步骤

1. 打开已经加载扩展脚本的番茄小说「章节管理」页。
2. 打开扩展 popup，选择章节并点击「开始上传」。
3. 等待 popup 关闭并回到章节管理页。
4. 修复前：页面不开始上传；刷新页面后才开始。

## 修前证据

- `background.js` 写入 `upload_session` 与 `upload_autostart` 后只执行 `chrome.tabs.update(..., { active: true })`，没有唤醒目标 tab 的 content script。
- 既有 `uploader.js` 实例只在 `init()` 读取一次 `upload_session`；典型标签页一直可见时，`visibilitychange` 不触发，URL 不变时 `MutationObserver` 也不触发。
- `detectAndAct()` 因而没有机会消费 `upload_autostart`；刷新页面重新执行 `init()` 后才恢复。
- 基线：修复前 `node tests/logic.test.cjs` 96/96 通过，但没有覆盖启动唤醒协议。

## 根因

新批次启动协议只有 storage 持久化事实，没有从 background 到目标 uploader 实例的确定性唤醒通知；`session` 内存缓存与 storage 脱节只是该协议缺口在既有页面上的直接表现。

## 修法

- `popup/popup.js` 记录 popup 打开前的活动 writer tabId，随 `START_UPLOAD` 传给 background。
- `background.js` 优先校验并激活该 source tab，避免多个 writer/publish 标签页时使用 `tabs.query()[0]` 命中错误页面；无效时回退到已有 writer tab 或新建后台页。
- background 写入会话后向目标 tab 发送 `PICKUP_SESSION`，主动唤醒已有 `uploader.js`。
- `uploader.js` 处理 `PICKUP_SESSION`，从 storage 接管新会话，清理旧 watchdog/当前任务/续传询问状态，再消费 `upload_autostart`。
- 新建 tab 的消息发送竞态保留 storage + `init()` 读取作为 fallback。
- 抽出 `shouldSwapSession`，busy 或旧 session 仍为 uploading 时拒绝被新批次瞬移，防止旧异步状态作用于新会话。
- 放弃方案：仅在 `detectAndAct()` 顶部重读 storage；该方案依赖 visibilitychange/路由变化触发，在典型标签页一直可见场景中仍可能完全不执行。

## 波及面与回归

- popup → background 的 START_UPLOAD 数据协议：新增可选 `sourceTabId`。
- background → uploader 的消息协议：新增 `PICKUP_SESSION`。
- uploader 会话接管：影响 `busy`、`awaitingTaskId`、watchdog、`resumePrompted`，均已纳入接管时的护栏/重置。
- 多 writer 标签页：优先使用 popup 启动前的活动 writer tab，避免错误页面消费全局 autostart。
- `node tests/logic.test.cjs`：103/103 通过（新增 7 个 session ownership 防护用例）。
- `node --check background.js content/uploader.js popup/popup.js`：通过。
- `git diff --check`：通过。
- `bash tests/run.sh`：逻辑测试 103/103 通过；UI 测试因环境缺少 Playwright Chromium 二进制失败，非本次代码错误。
- 浏览器真实番茄页面未在当前环境复现，需用户在扩展重新加载后验证「点击开始→无需刷新即进入上传」。

## 测试

- `tests/logic.test.cjs`：新增 `shouldSwapSession` 红→绿用例，覆盖空会话、同批次保护、空闲接管、busy/uploading 拒绝、completed 覆盖。
- 真实 tab 唤醒、content script 加载竞态和多 tab 路由需在 Chrome/番茄页面上做人工验收；零依赖测试无法模拟 Chrome Tabs API。

## 审查

- `docs/fixes/.reviews/fix-upload-startup-wakeup-cause-r1.md`：根因对抗审查，通过后采纳「主动定向唤醒 + storage fallback」方向。
- `docs/fixes/.reviews/fix-upload-startup-wakeup-r1.md`：独立 diff 审查发现首个实现的错误 tab 选择问题，已修正为 sourceTabId 优先并复跑测试。
