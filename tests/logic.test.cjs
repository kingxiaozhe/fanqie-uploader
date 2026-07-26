// ============================================================
//  tests/logic.test.cjs — 内容脚本纯逻辑回归测试（零依赖）
//  做法：从 content/*.js 源码原文按花括号匹配抽取具名函数，在沙箱里执行。
//  测的是"实际发布的代码原文"，不是重写版。运行：node tests/logic.test.cjs
// ============================================================
const fs = require("fs");
const path = require("path");

function extract(src, name) {
  const sig = src.indexOf("function " + name + "(");
  if (sig < 0) throw new Error("找不到函数 " + name);
  let i = src.indexOf("{", sig), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") { depth--; if (!depth) { i++; break; } }
  }
  return src.slice(sig, i);
}

const root = path.join(__dirname, "..");
const up = fs.readFileSync(path.join(root, "content/uploader.js"), "utf8");
const pub = fs.readFileSync(path.join(root, "content/publisher.js"), "utf8");
const popup = fs.readFileSync(path.join(root, "popup/popup.js"), "utf8");

// 沙箱：声明真实代码引用到的模块级变量
let session, rateBackoff = 1, netPublishResult = null, sawRateLimit = false, document;
let submitRejectDetail = null;          // publisher: 弹窗内联校验拒绝原因
let lastPublishedList = null;           // uploader: 接口全量列表缓存（喂给排期接续）
let chrome = { runtime: { sendMessage() { throw new Error("no-chrome"); } } }; // 日志调用在 try/catch 内，存根即可
const findLatestScheduledDate = () => null; // DOM 回退扫描存根（测接口全量分支时不触发）
eval(extract(up, "isNightTime"));
eval(extract(up, "computePublishTime"));
eval(extract(up, "nextFreeCadenceSlot"));
eval(extract(up, "assignRetryTimes"));
eval(extract(up, "noteRateSignal"));
eval(extract(up, "pickScheduleMs"));
eval(extract(up, "latestScheduledFromList"));
eval(extract(up, "toYMD"));
eval(extract(up, "computeScheduleStartDate"));
eval(extract(up, "bumpStartDate"));
eval(extract(up, "isDailyLimitRejection"));
eval(extract(up, "rescheduleAfterDailyLimit"));
eval(extract(up, "shouldSwapSession"));
eval(extract(pub, "classifyFailure"));
eval(extract(pub, "detectRiskControl"));
eval(extract(pub, "pureTitle"));
eval(extract(pub, "extractNumber"));
eval(extract(up, "sameTitle"));
eval(extract(popup, "cnToInt"));
eval(extract(popup, "numFromName"));
eval(extract(popup, "numFromText"));
eval(extract(popup, "decodeChapterBytes"));
eval(extract(popup, "readEOCD"));
eval(extract(popup, "readCentralDir"));
eval(extract(popup, "sliceEntryData"));
eval(extract(popup, "isChapterEntry"));

let P = 0, F = 0;
const ok = (n, c, g) => { if (c) { P++; console.log("✅ " + n); } else { F++; console.log("❌ " + n + "  → " + JSON.stringify(g)); } };

// ---- computePublishTime ----
session = { settings: { publishMode: "immediate" } };
ok("immediate → now", computePublishTime(0) === "now");
session = { settings: { publishMode: "auto", dailyChapters: 3, startHour: "06:00" }, scheduleStartDate: "2026-06-20" };
ok("auto 第4章晚于第1章(跨天)", new Date(computePublishTime(3)) > new Date(computePublishTime(0)));

// ---- isNightTime 边界（默认 23:00~07:00 跨午夜）----
session = { settings: { nightAvoid: true, nightStart: "23:00", nightEnd: "07:00" } };
const at = (h, m = 0) => new Date(2026, 5, 20, h, m).getTime();
ok("夜间 03:00 命中", isNightTime(at(3)));
ok("夜间 23:30 命中", isNightTime(at(23, 30)));
ok("白天 12:00 不命中", !isNightTime(at(12)));
ok("07:00 右开不命中", !isNightTime(at(7)));
ok("23:00 左闭命中", isNightTime(at(23)));
session = { settings: { nightAvoid: false } };
ok("未开避让恒 false", !isNightTime(at(3)));

// ---- 夜间避让：跳过夜间档 + 章序单调 ----
session = { settings: { publishMode: "auto", dailyChapters: 3, startHour: "22:00", nightAvoid: true, nightStart: "23:00", nightEnd: "07:00" }, scheduleStartDate: "2026-06-20" };
let prev = 0, mono = true, noNight = true;
for (let i = 0; i < 6; i++) { const t = new Date(computePublishTime(i)); if (t.getTime() < prev) mono = false; prev = t.getTime(); if (isNightTime(t.getTime())) noNight = false; }
ok("夜间避让: 章序单调", mono);
ok("夜间避让: 无夜间档", noNight);

// ---- 重发排期：未来沿用 / 过期改期 / 不撞档 ----
session = { settings: { publishMode: "auto", dailyChapters: 3, startHour: "06:00" } };
const iso = (d, h) => new Date(2026, 5, d, h, 0).toISOString();
const future = new Date(Date.now() + 1000 * 60 * 60 * 72).toISOString();
session.tasks = [
  { id: 1, status: "uploaded", publishTime: iso(16, 6) },
  { id: 5, publishTime: iso(16, 22) },  // 过期 → 改期
  { id: 8, publishTime: future },        // 未来 → 沿用
  { id: 9, publishTime: iso(17, 6) },    // 过期 → 改期（避开 5 占的档）
];
assignRetryTimes();
const g = (id) => session.tasks.find((t) => t.id === id).publishTime;
ok("重发: 未来章沿用原时间(id8)", g(8) === future);
ok("重发: 过期章改期(id5)", g(5) !== iso(16, 22));
ok("重发: 两改期章不撞档(5≠9)", g(5) !== g(9));

// ---- 自适应限流退避 ----
rateBackoff = 1; noteRateSignal(true); ok("限流 → 放大(>1)", rateBackoff > 1);
rateBackoff = 1; for (let i = 0; i < 10; i++) noteRateSignal(true); ok("连续限流封顶 ≤4", rateBackoff <= 4);
rateBackoff = 4; noteRateSignal(false); ok("平稳 → 回落(<4)", rateBackoff < 4);
rateBackoff = 1; noteRateSignal(false); ok("平稳不低于 1", rateBackoff === 1);

// ---- 失败原因归类 ----
netPublishResult = { ok: false, code: 1, message: "内容含违禁词" }; sawRateLimit = false;
ok("归类: 违禁内容", classifyFailure(new Error("x")).reason === "违禁内容");
netPublishResult = { ok: false, code: 1, message: "标题不能为空" };
ok("归类: 校验不通过", classifyFailure(new Error("x")).reason === "校验不通过");
netPublishResult = null; sawRateLimit = true;
ok("归类: 限流", classifyFailure(new Error("x")).reason === "限流");
netPublishResult = null; sawRateLimit = false;
ok("归类: 版本冲突", classifyFailure(new Error("版本冲突反复出现，已中止本章（将自动重试）")).reason === "版本冲突");
ok("归类: 正文未填入", classifyFailure(new Error("正文未成功填入")).reason === "正文未填入");
ok("归类: 超时未确认", classifyFailure(new Error("未跳转回章节管理页")).reason === "超时未确认");
// 弹窗内联校验拒绝（走不到接口）：优先暴露真实原因，别被错报成「超时未确认」
netPublishResult = null; sawRateLimit = false; submitRejectDetail = "定时发布时间不能早于当前时间";
{
  const r = classifyFailure(new Error("未跳转回章节管理页"));
  ok("归类: 弹窗校验拒绝优先(非超时)", r.reason === "校验不通过" && r.detail === "定时发布时间不能早于当前时间", r);
}
submitRejectDetail = null;

// ---- 风控检测 ----
const mkDoc = (sel, text) => ({ querySelector: (q) => (sel && q.includes(sel) ? {} : null), body: { textContent: text || "" } });
document = mkDoc(".captcha_verify_container", ""); ok("风控: 验证码容器命中", detectRiskControl() === "验证码/滑块验证");
document = mkDoc("", "请完成安全验证后继续"); ok("风控: 安全验证文案命中", detectRiskControl() === "需要安全验证");
document = mkDoc("", "登录已失效，请重新登录"); ok("风控: 登录异常命中", detectRiskControl() === "账号/登录异常");
document = mkDoc("", "正常的章节管理页内容"); ok("风控: 正常页不误报", detectRiskControl() === null);

// ---- 排期接续：从接口全量数据取最晚排期（修复只读当前 DOM 分页导致接续偏早撞满额日）----
const dayMs = (d, h) => new Date(2026, 5, d, h, 0).getTime();
ok("接续: publish_time 秒级时间戳", pickScheduleMs({ publish_time: Math.floor(dayMs(20, 6) / 1000) }) === dayMs(20, 6));
ok("接续: publish_time 毫秒时间戳", pickScheduleMs({ publish_time: dayMs(20, 6) }) === dayMs(20, 6));
ok("接续: 字符串日期可解析", pickScheduleMs({ publish_time: "2026-06-20 06:00:00" }) === new Date(2026, 5, 20, 6, 0).getTime());
ok("接续: 无时间字段 → null", pickScheduleMs({ title: "第1章" }) === null);
ok("接续: 全量取最晚", latestScheduledFromList([
  { publishMs: dayMs(18, 22) }, { publishMs: dayMs(21, 6) }, { publishMs: dayMs(20, 14) },
])?.getTime() === dayMs(21, 6));
ok("接续: 列表无时间 → null", latestScheduledFromList([{ publishMs: null }, {}]) === null);
ok("接续: 空列表 → null", latestScheduledFromList([]) === null);

// ---- 排期接续起始日：过去/未来边界（修复"最晚已排期落在过去 → 全批排到过去被番茄拒收"）----
session = { settings: { publishMode: "auto", startDateMode: "auto" } };
const _tmr = new Date(); _tmr.setDate(_tmr.getDate() + 1);
lastPublishedList = [{ publishMs: new Date(2020, 0, 1).getTime() }]; // 最晚已排期在很久以前
ok("接续起始: 最晚排期在过去 → 抬到明天", computeScheduleStartDate() === toYMD(_tmr));
lastPublishedList = null; // 一条都没读到 → 也不得排到今天/过去
ok("接续起始: 未读到排期 → 至少明天", computeScheduleStartDate() === toYMD(_tmr));
const _far = new Date(); _far.setDate(_far.getDate() + 30);
lastPublishedList = [{ publishMs: _far.getTime() }]; // 最晚已排期在未来
const _farPlus1 = new Date(_far); _farPlus1.setDate(_farPlus1.getDate() + 1);
ok("接续起始: 最晚排期在未来 → 次日接续", computeScheduleStartDate() === toYMD(_farPlus1));
lastPublishedList = null;

// ---- 每日上限(-1020)：判定 + 后续排期整体顺延一天重算 ----
ok("上限判定: 每日上限文案命中", isDailyLimitRejection("发布被拒", "更新作品数超出每日上限"));
ok("上限判定: code=-1020 命中", isDailyLimitRejection("发布被拒", "code=-1020"));
ok("上限判定: 其它拒绝不命中", !isDailyLimitRejection("发布被拒", "内容审核不通过"));
ok("上限判定: 其它归类不命中", !isDailyLimitRejection("校验不通过", "更新作品数超出每日上限"));
ok("顺延: bumpStartDate = 失败章日期+1(本地时区)",
  bumpStartDate(new Date(2026, 6, 11, 6, 0).toISOString()) === "2026-07-12");
ok("顺延: 无效时间回退明天", (() => {
  const d = new Date(); d.setDate(d.getDate() + 1);
  return bumpStartDate("not-a-date") === toYMD(d);
})());
session = {
  settings: { publishMode: "auto", dailyChapters: 3, startHour: "06:00" },
  scheduleStartDate: "2026-06-20",
  tasks: [
    { id: 1, publishTime: new Date(2026, 5, 20, 6, 0).toISOString() },   // -1020 失败章（已建草稿，不重排）
    { id: 2, publishTime: new Date(2026, 5, 20, 14, 0).toISOString() },  // 待发 → 顺延到 21 号
    { id: 3, publishTime: new Date(2026, 5, 20, 22, 0).toISOString() },  // 待发 → 顺延
    { id: 4, status: "uploaded", publishTime: new Date(2026, 5, 19, 6, 0).toISOString() }, // 已发不动
  ],
};
{
  const before4 = session.tasks[3].publishTime;
  const shifted = rescheduleAfterDailyLimit(1);
  ok("顺延: 命中后返回 true", shifted === true);
  ok("顺延: 起始日 +1", session.scheduleStartDate === "2026-06-21");
  ok("顺延: 待发章重排到次日起", new Date(session.tasks[1].publishTime).getDate() === 21);
  ok("顺延: 保持章序(id2 早于 id3)", new Date(session.tasks[1].publishTime) < new Date(session.tasks[2].publishTime));
  ok("顺延: 已发章不动", session.tasks[3].publishTime === before4);
  ok("顺延: 同日重复失败不重复顺延", rescheduleAfterDailyLimit(1) === false && session.scheduleStartDate === "2026-06-21");
}

// ---- 章节号解析：优先「第N章」，不被文件名里其它数字带偏 ----
ok("章节号: 第1章.txt → 1", numFromName("第1章.txt") === 1);
ok("章节号: 001.txt → 1", numFromName("001.txt") === 1);
ok("章节号: 2024第5章.txt → 5(不取年份)", numFromName("2024第5章.txt") === 5, numFromName("2024第5章.txt"));
ok("章节号: v2第3章.txt → 3(不取版本号)", numFromName("v2第3章.txt") === 3, numFromName("v2第3章.txt"));
ok("章节号: 第 56 章.txt → 56(容空格)", numFromName("第 56 章.txt") === 56, numFromName("第 56 章.txt"));
ok("章节号: 5 标题.txt → 5(无第章退首数字)", numFromName("5 标题.txt") === 5, numFromName("5 标题.txt"));
ok("章节号: 无数字 → null", numFromName("序章.txt") === null);

// ---- 中文数字章节：标题剥前缀 + 章节号解析（修复"第二十章 xx"前缀原样进标题框）----
ok("中文数字: cnToInt 二十 → 20", cnToInt("二十") === 20);
ok("中文数字: cnToInt 三十九 → 39", cnToInt("三十九") === 39);
ok("中文数字: cnToInt 一百零五 → 105", cnToInt("一百零五") === 105);
ok("中文数字: cnToInt 十 → 10", cnToInt("十") === 10);
ok("中文数字: cnToInt 两百 → 200", cnToInt("两百") === 200);
ok("中文数字: cnToInt 非法字符 → null", cnToInt("甲乙") === null);
ok("章节号: 第二十章 xx.md → 20", numFromName("第二十章 你好啊林光源.md") === 20, numFromName("第二十章 你好啊林光源.md"));
ok("章节号: 第一百零五章.txt → 105", numFromName("第一百零五章.txt") === 105);
ok("章节号: 正文首行中文数字 → 20", numFromText("第二十章 你好啊林光源\n正文…") === 20);
ok("标题剥前缀: 第20章 你好啊林光源 → 你好啊林光源", pureTitle("第20章 你好啊林光源") === "你好啊林光源");
ok("标题剥前缀: 第二十章 你好啊林光源 → 你好啊林光源(用户案例)", pureTitle("第二十章 你好啊林光源") === "你好啊林光源", pureTitle("第二十章 你好啊林光源"));
ok("标题剥前缀: 第 56 章 代价 → 代价(容空格)", pureTitle("第 56 章 代价") === "代价");
ok("标题剥前缀: 第二章：重算这笔账 → 重算这笔账(冒号分隔)", pureTitle("第二章：重算这笔账") === "重算这笔账");
ok("标题剥前缀: 无前缀不变", pureTitle("你好啊林光源") === "你好啊林光源");
ok("标题剥前缀: 剥空回退原标题", pureTitle("第二章") === "第二章");
ok("章节号兜底: extractNumber 第二十章 → 20", extractNumber("第二十章 你好") === 20);
ok("去重归一: 中文/阿拉伯数字前缀视为同章", sameTitle("第2章 重算这笔账", "第二章 重算这笔账"));

// ---- 章节文件编码自适应：UTF-8 优先，GBK/UTF-16 兜底（修复 GBK 稿导入整章乱码）----
const abuf = (arr) => Uint8Array.from(arr).buffer;
const U8 = [0xe4, 0xbd, 0xa0, 0xe5, 0xa5, 0xbd, 0xe4, 0xb8, 0x96, 0xe7, 0x95, 0x8c]; // 你好世界 UTF-8
const GBK = [0xc4, 0xe3, 0xba, 0xc3, 0xca, 0xc0, 0xbd, 0xe7];                          // 你好世界 GBK
const U16LE = [0x60, 0x4f, 0x7d, 0x59, 0x16, 0x4e, 0x4c, 0x75];                        // 你好世界 UTF-16LE
const U16BE = [0x4f, 0x60, 0x59, 0x7d, 0x4e, 0x16, 0x75, 0x4c];                        // 你好世界 UTF-16BE
ok("编码: UTF-8 中文", decodeChapterBytes(abuf(U8)) === "你好世界");
ok("编码: GBK 兜底(非法UTF-8→GBK)", decodeChapterBytes(abuf(GBK)) === "你好世界", decodeChapterBytes(abuf(GBK)));
ok("编码: UTF-8+BOM 去BOM", decodeChapterBytes(abuf([0xef, 0xbb, 0xbf, ...U8])) === "你好世界");
ok("编码: UTF-16LE(FF FE)", decodeChapterBytes(abuf([0xff, 0xfe, ...U16LE])) === "你好世界");
ok("编码: UTF-16BE(FE FF)", decodeChapterBytes(abuf([0xfe, 0xff, ...U16BE])) === "你好世界");
ok("编码: 纯ASCII不误判", decodeChapterBytes(abuf([...Buffer.from("Hello, world.")])) === "Hello, world.");
ok("编码: 中英混排UTF-8不误判为GBK", decodeChapterBytes(abuf([...Buffer.from("第1章 Hi 世界", "utf8")])) === "第1章 Hi 世界");
ok("编码: 空内容不崩", decodeChapterBytes(abuf([])) === "");
// 已知边界（requirements 开放问题记录）：恰为合法 UTF-8 的 GBK 字节会被判为 UTF-8。
// 不追求算法覆盖此歧义（真实整章 GBK 稿几乎不可能全程合法 UTF-8）——用例锁定当前行为，
// 避免上面的 GBK 用例造成"GBK 永远兜底成功"的安慰剂错觉（Codex r1 采纳）。
ok("编码: 合法UTF-8优先(已知GBK歧义边界 C2 A1→¡)", decodeChapterBytes(abuf([0xc2, 0xa1])) === "¡");

// ---- ZIP 解析同步部分（readEOCD/readCentralDir/sliceEntryData）；DEFLATE 端到端解压依赖 ----
// ---- async + DecompressionStream，不在本零依赖沙箱覆盖，须走 playwright/人工（见 design B7）。----
const zipDv = (arr) => new DataView(Uint8Array.from(arr).buffer);
// 真实 `zip -0 -X` 生成的 STORED 压缩包：第1章.txt / 第2章.txt（UTF-8 文件名）
const BOOK = [80, 75, 3, 4, 10, 0, 0, 0, 0, 0, 71, 183, 243, 92, 62, 46, 178, 145, 32, 0, 0, 0, 32, 0, 0, 0, 11, 0, 0, 0, 231, 172, 172, 49, 231, 171, 160, 46, 116, 120, 116, 231, 172, 172, 228, 184, 128, 231, 171, 160, 32, 232, 181, 183, 232, 136, 170, 10, 230, 173, 163, 230, 150, 135, 228, 184, 128, 228, 186, 140, 228, 184, 137, 80, 75, 3, 4, 10, 0, 0, 0, 0, 0, 71, 183, 243, 92, 95, 194, 237, 162, 32, 0, 0, 0, 32, 0, 0, 0, 11, 0, 0, 0, 231, 172, 172, 50, 231, 171, 160, 46, 116, 120, 116, 231, 172, 172, 228, 186, 140, 231, 171, 160, 32, 233, 163, 142, 230, 179, 162, 10, 230, 173, 163, 230, 150, 135, 229, 155, 155, 228, 186, 148, 229, 133, 173, 80, 75, 1, 2, 30, 3, 10, 0, 0, 0, 0, 0, 71, 183, 243, 92, 62, 46, 178, 145, 32, 0, 0, 0, 32, 0, 0, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 164, 129, 0, 0, 0, 0, 231, 172, 172, 49, 231, 171, 160, 46, 116, 120, 116, 80, 75, 1, 2, 30, 3, 10, 0, 0, 0, 0, 0, 71, 183, 243, 92, 95, 194, 237, 162, 32, 0, 0, 0, 32, 0, 0, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 164, 129, 73, 0, 0, 0, 231, 172, 172, 50, 231, 171, 160, 46, 116, 120, 116, 80, 75, 5, 6, 0, 0, 0, 0, 2, 0, 2, 0, 114, 0, 0, 0, 146, 0, 0, 0, 0, 0];
const eocdB = readEOCD(zipDv(BOOK));
ok("ZIP: EOCD 定位(2条目)", eocdB.cdCount === 2 && eocdB.cdOffset === 146, eocdB);
const entB = readCentralDir(zipDv(BOOK), eocdB);
ok("ZIP: 中央目录读出2条", entB.length === 2);
ok("ZIP: 文件名 UTF-8 解码", decodeChapterBytes(entB[0].nameBytes.buffer) === "第1章.txt", decodeChapterBytes(entB[0].nameBytes.buffer));
ok("ZIP: STORED 方法识别", entB[0].method === 0);
ok("ZIP: STORED 切片内容", decodeChapterBytes(sliceEntryData(zipDv(BOOK), entB[0]).slice.buffer).startsWith("第一章 起航"));
// bit3 流式写入（局部头 size=0）：切片长度须取自中央目录，否则出空章（评审 B2）
const BIT3 = [80, 75, 3, 4, 10, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5, 0, 0, 0, 97, 46, 116, 120, 116, 104, 101, 108, 108, 111, 80, 75, 7, 8, 134, 166, 16, 54, 5, 0, 0, 0, 5, 0, 0, 0, 80, 75, 1, 2, 30, 3, 10, 0, 8, 0, 0, 0, 0, 0, 0, 0, 134, 166, 16, 54, 5, 0, 0, 0, 5, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 97, 46, 116, 120, 116, 80, 75, 5, 6, 0, 0, 0, 0, 1, 0, 1, 0, 51, 0, 0, 0, 56, 0, 0, 0, 0, 0];
{
  const dvb = zipDv(BIT3);
  const e = readCentralDir(dvb, readEOCD(dvb));
  const { slice } = sliceEntryData(dvb, e[0]);
  ok("ZIP: bit3流式切片取中央目录size(B2)", slice.length === 5 && decodeChapterBytes(slice.buffer) === "hello", slice.length);
}
ok("ZIP: 非 ZIP 字节抛错", (() => { try { readEOCD(zipDv([1, 2, 3, 4, 5, 6, 7, 8])); return false; } catch (_) { return true; } })());
// 章节条目过滤（先过滤再解压：剔元数据/隐藏文件与目录/非章节扩展）
ok("过滤: 普通章节保留", isChapterEntry("第1章.txt") && isChapterEntry("sub/第2章.md"));
ok("过滤: __MACOSX 剔除", !isChapterEntry("__MACOSX/._第1章.txt"));
ok("过滤: 隐藏文件/目录剔除", !isChapterEntry(".draft/第1章.txt") && !isChapterEntry(".hidden.txt"));
ok("过滤: 目录项剔除", !isChapterEntry("chapters/"));
ok("过滤: 非章节扩展剔除", !isChapterEntry("cover.jpg") && !isChapterEntry("readme"));
ok("过滤: 反斜杠隐藏目录也剔除", !isChapterEntry("book\\.draft\\001.txt") && isChapterEntry("book\\第1章.txt"));

// ---- 20260726 修复：popup 点击开始后必须刷新页面才上传 ----
// uploader 缓存 session 拒绝刷新 + background 没主动唤醒 content script：startUpload 标记
// 死锁在 storage。修法：抽出纯函数 shouldSwapSession 守"会话所有权替换"的不变量。
// PICKUP_SESSION 处理函数 + 此函数共同保证：旧批 busy/uploading 时拒绝被新批踢掉，
// 旧批空闲时无脑换上（不变量：同 sessionId 不覆盖保护内存增量）。
{
  ok("swap: stored 为空 → 不换",            shouldSwapSession(null,  null,                                                       { busy: false }) === false);
  ok("swap: 当前 null + 有 stored → 换上",   shouldSwapSession(null,  { sessionId: "s_new" },                                     { busy: false }) === true);
  ok("swap: 同 sessionId → 不换(保护内存增量)", shouldSwapSession({ sessionId: "s_a" }, { sessionId: "s_a" },               { busy: false }) === false);
  ok("swap: 新 sessionId + 空闲 → 换上",     shouldSwapSession({ sessionId: "s_a", status: "stopped" }, { sessionId: "s_b" }, { busy: false }) === true);
  ok("swap: 新 sessionId + busy → 拒绝踢",   shouldSwapSession({ sessionId: "s_a", status: "uploading" }, { sessionId: "s_b" }, { busy: true  }) === false);
  ok("swap: 新 sessionId + uploading → 拒绝踢", shouldSwapSession({ sessionId: "s_a", status: "uploading" }, { sessionId: "s_b" }, { busy: false }) === false);
  ok("swap: 完成会话可被覆盖",               shouldSwapSession({ sessionId: "s_a", status: "completed" }, { sessionId: "s_b" }, { busy: false }) === true);
}

console.log(`\n内容脚本逻辑：${P}/${P + F} 通过`);
process.exit(F ? 1 : 0);
