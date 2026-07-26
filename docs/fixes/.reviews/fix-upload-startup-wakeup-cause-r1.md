# 根因与修法对抗审查：upload startup wakeup

- 日期：2026-07-26
- 结果：通过（采纳修正）

## 审查结论

根因方向正确但需要上提：不是单纯 session 缓存未刷新，而是 background 写入持久化启动信号后没有向既有 uploader 建立确定性唤醒通道。仅在 `detectAndAct()` 顶部重读 storage 不足，因为典型标签页一直可见时没有 visibilitychange，URL 不变时也没有路由观察事件。

## 修法判断

采纳「定向 `PICKUP_SESSION` 消息 + storage fallback」：background 负责主动推送，uploader 负责从 storage 接管会话；新建 tab 的 content script 尚未就绪时仍由 init 读取 storage 恢复。

补充 session ownership 护栏：busy 或旧 session 为 uploading 时拒绝新 session 覆盖，接管时清理 watchdog、awaitingTaskId 与 resumePrompted。

## 放弃方案

仅重读 storage、仅 reload 页面、或让 popup 直接承担消息重试均不如主动消息 + 持久化 fallback：前者仍依赖偶然触发，reload 破坏用户页面状态，popup 关闭后不适合承担可靠协调。

## 波及面

popup START_UPLOAD 数据、background tab 选择与消息路由、uploader 会话状态机和新消息协议。多 writer 场景要求 sourceTabId 优先，否则全局 query 首项可能唤醒错误页面。
