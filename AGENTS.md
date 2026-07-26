# fanqie-uploader

番茄小说作者后台批量上传器：一个零构建、零运行时依赖的 Chrome Manifest V3 桌面扩展，用于从本地 `.txt`/`.md`/ZIP 导入章节并串行执行发布或存稿流程。

## 技术栈

- JavaScript 原生 ES2020+，Chrome MV3
- 无框架、无包管理、无构建步骤
- 测试：Node.js CommonJS 逻辑测试；Playwright UI 测试按环境可选
- 交付形态：Chrome 浏览器扩展（桌面）
- 版本控制：remote，`origin` 为 `kingxiaozhe/fanqie-uploader`，主分支 `master`

## 常用命令

- 安装依赖：无需安装（零依赖）
- 开发运行：在 `chrome://extensions` 开启开发者模式，加载本目录
- 构建：无需构建；发布打包运行 `bash pack.sh`
- 测试：`bash tests/run.sh`
- 逻辑测试：`node tests/logic.test.cjs`

## 关键目录

- `manifest.json`：MV3 权限、页面匹配和入口配置
- `popup/`：本地章节导入、设置和批次启动 UI
- `background.js`：Service Worker 消息总线、标签页和通知管理
- `content/`：章节调度、发布页操作和网络钩子
- `sidepanel/`：进度展示、停止、重发和 CSV 导出
- `_locales/`：中文与英文国际化资源
- `tests/`：零依赖逻辑测试及可选 Playwright UI 测试

## 安全边界

- 用户章节、设置和敏感词仅保存在 `chrome.storage.local`，不得上传外部服务。
- 不得新增权限、host permission 或 MAIN world 注入范围而不更新 `PRIVACY.md` 并在提交说明中声明理由。
- 不得引入远程代码、`eval`、硬编码凭据或绕过串行发布与节奏限制的实现。
- 变更番茄页面交互前，先检查 `content/publisher.js` 的 `SEL`、真实页面行为和选择器自检路径。

修改代码前按需读取 `.claude/rules/` 中与路径相关的规则，并始终读取 `coding-style.md`、`testing.md`、`security.md`。
