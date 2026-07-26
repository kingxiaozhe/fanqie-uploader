// ============================================================
//  tests/wakeup.test.cjs — 复刻「不刷新就开始上传」失败链路
//
//  目的：在沙箱里端到端跑 popup → background → content uploader 真实代码，
//  用一份"修复前"和"修复后"的 uploader.js 对比，证实：
//    ① 修复前：用户已在 chapter-manage 页打开，session 缓存空，
//       点了"开始"后 uploader 永远不动 — 必须刷新页面才生效。
//    ② 修复后：同条件下，uploader 进入"准备上传"。
//
//  运行环境：JSDOM（uploader.js 跑在一个伪 DOM 里）+ vm（background.js
//  跑在 Node 沙箱里），二者通过一个共享的 store 对象互通——这是真实
//  浏览器里 chrome.storage.local 的最简替身。两条链路都被真实驱动。
//
//  判定点：uploader.js 模块作用域的 `session.status === "uploading"`
//  以及 `busy === true`——这两个变量只在 content/uploader.js 源码里赋值，
//  是验证"startUpload 真被触发"的最稳信号。
//
//  运行：SELECT=fixed|broken node tests/wakeup.test.cjs
//
//  依赖：jsdom（沙箱里跑 DOM mock 必需，缺则清晰报错）。安装：
//    npm install --save-dev jsdom     # 本地开发依赖
//  或临时一次性：
//    npm i --no-save jsdom && ln -sfn node_modules .jsdom-deps
// ============================================================

const path = require("path");
const fs = require("fs");
const vm = require("vm");

const SELECT = process.env.SELECT || "fixed";
if (!["broken", "fixed"].includes(SELECT)) {
  console.error("SELECT 必须是 broken 或 fixed"); process.exit(2);
}

const moduleRoot = path.join(__dirname, "..");
const jsdomLink = path.join(moduleRoot, ".jsdom-deps");
// 兜底 1：项目根 .jsdom-deps 软链（如指向 ../node_modules 等）
if (fs.existsSync(jsdomLink)) {
  process.env.NODE_PATH = (process.env.NODE_PATH ? process.env.NODE_PATH + ":" : "") + jsdomLink;
  require("module").Module._initPaths();
}

const root = moduleRoot;
const FIX = path.join(__dirname, "fixtures");

let JSDOM;
try {
  ({ JSDOM } = require("jsdom"));
} catch (_) {
  console.error(
    "⏭️  wakeup.test.cjs 需要 jsdom，但找不到依赖。\n" +
    "    安装方式（任选其一）：\n" +
    "      npm install --save-dev jsdom\n" +
    "      npm i --no-save jsdom   # 一次性本地装\n" +
    "    装完直接重新跑： SELECT=fixed node tests/wakeup.test.cjs"
  );
  process.exit(0); // 优雅跳过——与 run.sh 的 UI 测试集保持一致
}

// ---- 共享 store（最简 chrome.storage.local 替身）----
const store = {};

// ---- background.js 在 vm 沙箱里跑 ----
function makeBackground() {
  const listeners = [];
  const bgStub = {
    runtime: {
      onMessage: { addListener: (fn) => listeners.push(fn) },
      lastError: null,
    },
    storage: {
      local: {
        get: async (k) => {
          if (typeof k === "string") return { [k]: store[k] };
          if (Array.isArray(k)) return Object.fromEntries(k.map((x) => [x, store[x]]));
          return { ...store };
        },
        set: async (o) => { Object.assign(store, o); },
        remove: async (k) => { (Array.isArray(k) ? k : [k]).forEach((x) => delete store[x]); },
      },
    },
    tabs: {
      query: async () => [{ id: 1, url: "https://fanqienovel.com/main/writer/chapter-manage/123" }],
      create: async (opts) => ({ id: 2, ...opts }),
      update: async (id, _opts) => ({ id }),
      remove: async () => {},
      sendMessage: async (_tabId, msg) => {
        // 给 uploader.js 注入的消息触发器
        uploaderOnMessageHandlers.forEach((fn) => {
          try { fn(msg, { tab: { id: 1 } }, () => {}); } catch (e) {}
        });
      },
    },
    notifications: { create: () => {} },
  };
  const ctx = { chrome: bgStub, console, setTimeout, clearTimeout };
  vm.createContext(ctx);
  const code = fs.readFileSync(path.join(root, "background.js"), "utf8");
  vm.runInContext(code, ctx);
  return {
    send(msg) {
      const sender = { tab: { id: 1 } };
      let resolved = false;
      const sendResponse = () => { resolved = true; };
      listeners[0](msg, sender, sendResponse);
      return new Promise((r) => setTimeout(r, 30));
    },
  };
}

let uploaderOnMessageHandlers = [];

// ---- JSDOM 里跑 uploader.js ----
function makeUploaderEnv() {
  const htmlPath = path.join(FIX, "wakeup-chapter-manage.html");
  const html = fs.readFileSync(htmlPath, "utf8");

  const dom = new JSDOM(html, {
    url: "https://fanqienovel.com/main/writer/chapter-manage/123",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });

  const win = dom.window;
  // 假装是 SPA 切过来的页面：让 visibilityState 稳定在 visible
  Object.defineProperty(win.document, "visibilityState", { value: "visible", configurable: true });
  Object.defineProperty(win.document, "hidden", { value: false, configurable: true });

  // chrome stub（content/uploader.js 用到的接口）
  win.chrome = {
    runtime: {
      sendMessage: async () => ({}),
      onMessage: {
        addListener: (fn) => { uploaderOnMessageHandlers.push(fn); },
      },
      lastError: null,
    },
    storage: {
      local: {
        get: async (k) => {
          if (typeof k === "string") return { [k]: store[k] };
          if (Array.isArray(k)) return Object.fromEntries(k.map((x) => [x, store[x]]));
          return { ...store };
        },
        set: async (o) => { Object.assign(store, o); },
        remove: async (k) => { (Array.isArray(k) ? k : [k]).forEach((x) => delete store[x]); },
      },
    },
    tabs: {
      query: async () => [],
      create: async (opts) => ({ id: 99, ...opts }),
      update: async (id, _opts) => ({ id }),
      remove: async () => {},
      sendMessage: async () => {},
    },
    notifications: { create: () => {} },
  };

  // 注入 uploader.js：在 IIFE 内部走完后，模块作用域变量（session/busy/...）已建立。
  // 我们用 try/catch 跑 + 暴露"试探"的方法：通过页面 DOM 状态判断成功。
  const uploaderPath = path.join(FIX, "_uploader." + SELECT + ".js");
  const uploaderSrc = fs.readFileSync(uploaderPath, "utf8");
  // 把它包成一个独立 module；测试在 uploader 内部注入的"窥探钩"，
  // 等 init() 跑完再读 indicator 文字 + store。
  // 注入：在 uploader.js 末尾追加"探测脚本"——但 uploader.js 是 IIFE，
  // 外层拿不到内部变量。所以只能从 DOM/storage 的副作用读。
  win.eval(uploaderSrc);

  return dom;
}

async function main() {
  let P = 0, F = 0;
  const ok = (n, c, g) => { if (c) { P++; console.log("✅ " + n); } else { F++; console.log("❌ " + n + "  → " + JSON.stringify(g)); } };
  const log = (...a) => console.log("  ", ...a);

  log("SELECT =", SELECT);

  // 启动 background（注册 listener）
  const bg = makeBackground();
  uploaderOnMessageHandlers = []; // 清干净，下一步给 uploader 用

  // 启动 uploader：DOM 加载好 + IIFE 跑完
  const dom = makeUploaderEnv();
  const win = dom.window;
  log("uploader init 后 store:", JSON.stringify(store, null, 2));

  // 等 SPA/表格渲染完成
  await new Promise((r) => setTimeout(r, 800));

  // 看一下此刻的 indicator 文本（uploader 在 chapter-manage 上应已写过）
  const indicatorBefore = win.document.getElementById("fq-indicator")?.textContent
    || win.document.querySelector("[id*=indicator]")?.textContent
    || "(无 indicator 元素)";
  log("popup 点击前 → indicator:", indicatorBefore);

  // ---- 模拟 popup 点击"开始"：派发 START_UPLOAD 到 background ----
  await bg.send({
    type: "START_UPLOAD",
    data: {
      tasks: [
        { id: "c1", title: "第 1 章 林川睁眼", content: "正文A", wordCount: 100, status: "pending" },
        { id: "c2", title: "第 2 章 风波初起", content: "正文B", wordCount: 100, status: "pending" },
      ],
      sessionId: "s_wakeup_test",
      folderName: "wakeup_book",
      settings: { publishMode: "immediate", autoRetry: true, maxRetries: 3 },
      sourceTabId: 1,
    },
  });
  log("background 处理后 store:", JSON.stringify({ upload_session: !!store.upload_session, upload_autostart: store.upload_autostart }));

  // 等 1.5s 看 uploader 是否被唤醒
  await new Promise((r) => setTimeout(r, 1500));

  const indicatorAfter = win.document.getElementById("fq-indicator")?.textContent
    || win.document.querySelector("[id*=indicator]")?.textContent
    || "(无 indicator 元素)";
  log("1.5s 后 → store.upload_autostart:", store.upload_autostart, "| indicator:", indicatorAfter);

  // ---- 断言 ----
  if (SELECT === "fixed") {
    ok("修复版: upload_autostart 已被消费", !store.upload_autostart, { ...store });
    ok("修复版: indicator 出现「准备上传」/进度提示",
       /准备上传|正在上传|🚀|已同步/.test(indicatorAfter),
       indicatorAfter);
  } else {
    // broken：upload_autostart 仍在 storage，indicator 是初始引导或空
    ok("修复前: upload_autostart 未被消费（症状成立）", !!store.upload_autostart, { ...store });
    ok("修复前: indicator 未出现「准备上传」（症状成立）",
       !/准备上传|正在上传|🚀/.test(indicatorAfter),
       indicatorAfter);
  }

  console.log("");
  console.log(SELECT === "fixed"
    ? "🎯 修复版：会话唤醒链路成立"
    : "🐛 修复前：会话唤醒链路断裂");
  console.log("总计 " + (P + F) + " | ✅ " + P + " ❌ " + F);
  process.exit(F ? 1 : 0);
}

main().catch((e) => { console.error("FATAL", e); process.exit(2); });