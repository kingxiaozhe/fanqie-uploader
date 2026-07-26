# 独立 diff 审查：upload startup wakeup

- 日期：2026-07-26
- 初审结果：发现 1 个高严重性问题，已修复并复跑验证

## 初审发现

`background.js` 初版通过 `tabs.query({ url: writer/* })[0]` 选择唤醒目标，多个 writer/publish 标签页同时存在时可能把 `PICKUP_SESSION` 发给错误页面，导致真正章节管理页仍需刷新，且存在错误作品被启动的风险。

## 采纳修正

`popup.js` 传递 popup 打开前的活动 `sourceTabId`；background 优先校验该 tab 为 fanqie writer URL 并激活，只有无效时才回退到已有 writer tab 或新建页。保留 storage fallback 处理新 tab content script 尚未就绪的竞态。

## 复审凭证

- `node tests/logic.test.cjs`：103/103 通过
- `node --check background.js`：通过
- `node --check content/uploader.js`：通过
- `node --check popup/popup.js`：通过
- `git diff --check`：通过

## 残余限制

当前零依赖测试无法模拟 Chrome Tabs API、真实 content script 加载时序或番茄页面；需在 Chrome 中人工验证真实启动链路。
