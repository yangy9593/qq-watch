// QQ 变更监控：GitHub 仓库 README + X 账号 → QQ 私聊/群聊
// - README 变化：发「变更段落」文字 + 完整 README.md 文件
// - X 变化：发新推文摘要与链接
// 无第三方依赖（本地调试如需代理，装 undici，见 README）
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

const GH_REPO = (process.env.GH_REPO || "").trim(); // "owner/repo"
const GH_BRANCH = process.env.GH_BRANCH || "main";
const X_USER = (process.env.X_USER || "").trim().replace(/^@/, ""); // 不含 @
const APPID = process.env.QQ_APPID;
const SECRET = process.env.QQ_SECRET;
const TARGET = process.env.QQ_TARGET || ""; // "c2c:OPENID" 或 "group:OPENID"
const GH_TOKEN = process.env.GITHUB_TOKEN || "";
const FORCE = process.env.FORCE_NOTIFY === "1";
const DRY = process.env.DRY_RUN === "1";
const STATE_FILE = path.resolve(process.cwd(), "state.json");
const PREV_README = path.resolve(process.cwd(), "readme.prev.md");
const DIFF_TEXT_LIMIT = Number(process.env.DIFF_TEXT_LIMIT || 1200);

if (!GH_REPO && !X_USER) {
  console.error("[init] set GH_REPO (owner/repo) and/or X_USER before running");
  process.exit(1);
}

// ── 可选代理（本地调试用；Actions 上不需要）─────────────────
const PROXY = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || "";
if (PROXY) {
  try {
    const { ProxyAgent, setGlobalDispatcher } = await import("undici");
    setGlobalDispatcher(new ProxyAgent(PROXY));
    console.log(`[init] proxy: ${PROXY}`);
  } catch {
    console.log("[init] proxy env set but undici missing; using direct fetch");
  }
}

const ghHeaders = {
  "user-agent": "qq-watch",
  accept: "application/vnd.github+json",
  ...(GH_TOKEN ? { authorization: `Bearer ${GH_TOKEN}` } : {}),
};

async function jsonFetch(url, init = {}, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30000) });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
      return JSON.parse(text);
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw lastErr;
}

async function textFetch(url, headers = {}, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 120)}`);
      return text;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw lastErr;
}

// ── 数据源 ────────────────────────────────────────────────
async function latestCommit() {
  const list = await jsonFetch(`https://api.github.com/repos/${GH_REPO}/commits?per_page=1`, {
    headers: ghHeaders,
  });
  const c = list[0];
  if (!c) return null;
  return {
    sha: c.sha,
    short: c.sha.slice(0, 7),
    message: (c.commit?.message || "").split("\n")[0].slice(0, 120),
    author: c.commit?.author?.name || c.author?.login || "",
    date: c.commit?.author?.date || "",
    url: c.html_url,
  };
}

async function readmeText() {
  if (process.env.README_FILE) return fs.readFile(process.env.README_FILE, "utf8"); // 本地调试用
  const url = `https://raw.githubusercontent.com/${GH_REPO}/${GH_BRANCH}/README.md`;
  return textFetch(url, { "user-agent": "qq-watch" });
}

async function latestTweets() {
  const data = await jsonFetch(`https://api.fxtwitter.com/2/profile/${X_USER}/statuses`, {
    headers: { "user-agent": "qq-watch", accept: "application/json" },
  });
  return (data.results || [])
    .filter((t) => t.type === "status" && t.id)
    .map((t) => ({
      id: String(t.id),
      text: (t.text || "").replace(/\s+/g, " ").trim(),
      date: t.created_at || "",
      url: t.url || `https://x.com/${X_USER}/status/${t.id}`,
    }));
}

// ── 工具 ──────────────────────────────────────────────────
const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const gt = (a, b) => (a.length === b.length ? a > b : a.length > b.length);

function parseDate(input) {
  if (!input) return null;
  const m = String(input).match(/^\w{3} (\w{3}) (\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{4}) (\d{4})$/);
  if (m) {
    const d = new Date(`${m[5]}-${m[1]}-${m[2]}T${m[3]}${m[4].slice(0, 3)}:${m[4].slice(3)}`);
    if (!Number.isNaN(d.getTime())) return d;
  }
  const d = new Date(input);
  return Number.isNaN(d.getTime()) ? null : d;
}

function fmtDate(input) {
  if (!input) return "";
  const d = parseDate(input);
  if (!d) return input;
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

// ── Markdown → QQ 可读纯文本 ────────────────────────────────
function stripInline(s) {
  let t = s;
  t = t.replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, "$1"); // 图片 → alt
  t = t.replace(/\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (m, text, url) => {
    const label = (text || "").trim();
    const abs = /^https?:\/\//i.test(url);
    if (!label) return abs ? url : "";
    if (!abs) return label; // 相对路径只留文字，避免重复
    if (/^https?:\/\//i.test(label) || label === url) return url;
    return `${label}（${url}）`;
  });
  t = t.replace(/`{1,3}([^`]*)`{1,3}/g, "$1"); // 行内代码
  t = t.replace(/(\*\*|__)(.*?)\1/g, "$2"); // 粗体
  t = t.replace(/~~(.*?)~~/g, "$1"); // 删除线
  t = t.replace(/(^|[^*\w])\*([^*\n]+)\*(?=[^*\w]|$)/g, "$1$2"); // 斜体 *
  t = t.replace(/(^|[^_\w])_([^_\n]+)_(?=[^_\w]|$)/g, "$1$2"); // 斜体 _
  t = t.replace(/<\/?[a-zA-Z][\w-]*(\s[^>]*)?\/?>/g, ""); // html 标签
  t = t.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  return t;
}

function mdLine(rawLine) {
  let l = String(rawLine ?? "").replace(/\r$/, "");
  l = l.replace(/^(?:\s{0,3}>\s?)+/, ""); // 先剥引用前缀（可能嵌套）
  if (/^\s*```|^\s*~~~/.test(l)) return ""; // 代码围栏
  if (/^\s*<!--.*-->\s*$/.test(l)) return "";
  if (/^\s*\[!(CAUTION|TIP|NOTE|WARNING|IMPORTANT)\]\s*$/i.test(l)) return ""; // 告示块标记
  if (/^\s*\|?[\s:|-]*-{2,}[\s:|-]*\|?\s*$/.test(l) && l.includes("|")) return ""; // 表格分隔行
  l = l.replace(/^\s{0,3}#{1,6}\s*/, ""); // 标题
  l = l.replace(/^\s*[-*+]\s+/, "· "); // 无序列表
  l = l.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").join("  "); // 表格
  l = stripInline(l);
  l = l.replace(/^\s*([-*_])\1{2,}\s*$/, ""); // 分隔线
  if (/^\s*(bash|shell|sh|python|json|yaml|yml|js|javascript|text|powershell|cmd|ini|toml|html|css)\s*$/i.test(l))
    return ""; // 代码块语言名残留
  return l.trimEnd();
}

function mdToPlain(text) {
  return String(text)
    .split("\n")
    .map(mdLine)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

// 行级差异：裁掉公共前后缀，只保留变更块
function diffBlocks(prev, next) {
  const a = prev.split("\n");
  const b = next.split("\n");
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p += 1;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s += 1;
  return {
    removed: a.slice(p, a.length - s),
    added: b.slice(p, b.length - s),
    startLine: p + 1,
    totalLines: b.length,
  };
}

function renderDiff(d, limit = DIFF_TEXT_LIMIT) {
  const out = [];
  for (const line of d.removed) if (line.trim()) out.push(`- ${line}`.trimEnd());
  for (const line of d.added) if (line.trim()) out.push(`+ ${line}`.trimEnd());
  let text = out.join("\n");
  if (text.length > limit) text = `${text.slice(0, limit)}\n…（变更过长，已截断到这里）`;
  if (!text.trim()) text = "（仅空白/格式变化）";
  return text;
}

// ── QQ 发送 ───────────────────────────────────────────────
let cachedToken = null;
async function qqToken() {
  if (cachedToken) return cachedToken;
  if (!APPID || !SECRET) throw new Error("QQ_APPID / QQ_SECRET missing");
  const tok = await jsonFetch("https://bots.qq.com/app/getAppAccessToken", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ appId: APPID, clientSecret: SECRET }),
  });
  if (!tok.access_token) throw new Error(`token failed: ${JSON.stringify(tok)}`);
  cachedToken = tok.access_token;
  return cachedToken;
}

function targetBase() {
  const [scope, openid] = TARGET.split(":");
  if (!openid) throw new Error('QQ_TARGET must be "c2c:OPENID" or "group:OPENID"');
  return scope === "group"
    ? `https://api.sgroup.qq.com/v2/groups/${openid}`
    : `https://api.sgroup.qq.com/v2/users/${openid}`;
}

async function qqAuthHeaders() {
  return {
    authorization: `QQBot ${await qqToken()}`,
    "content-type": "application/json",
  };
}

async function qqSendText(content) {
  const r = await jsonFetch(`${targetBase()}/messages`, {
    method: "POST",
    headers: await qqAuthHeaders(),
    body: JSON.stringify({
      content: content.slice(0, 1800),
      msg_type: 0,
      msg_seq: Math.floor(Math.random() * 100000) + 1,
    }),
  });
  return r.id;
}

// 把长文本按段落切成多条（默认 1800 字/条，最多 maxChunks 条）
function chunkText(text, limit = 1800, maxChunks = 3) {
  const parts = [];
  let buf = "";
  for (const para of text.split("\n")) {
    if (!buf) buf = para;
    else if (buf.length + para.length + 1 <= limit) buf += `\n${para}`;
    else {
      parts.push(buf);
      buf = para;
      if (parts.length >= maxChunks) break;
    }
  }
  if (buf && parts.length < maxChunks) parts.push(buf);
  // 单行超长时硬切
  return parts.flatMap((p) => {
    if (p.length <= limit) return [p];
    const out = [];
    for (let i = 0; i < p.length; i += limit) out.push(p.slice(i, i + limit));
    return out;
  }).slice(0, maxChunks);
}

// ── 主流程 ────────────────────────────────────────────────
let state = {};
try {
  state = JSON.parse(await fs.readFile(STATE_FILE, "utf8"));
} catch {
  state = {};
}
let prevReadme = "";
try {
  prevReadme = await fs.readFile(PREV_README, "utf8");
} catch {
  prevReadme = "";
}

const firstRun = !state.readme && !state.x;
const [commit, readme, tweets] = await Promise.all([
  GH_REPO ? latestCommit().catch((e) => ({ error: String(e.message || e) })) : null,
  GH_REPO ? readmeText().catch((e) => ({ error: String(e.message || e) })) : null,
  X_USER ? latestTweets().catch((e) => ({ error: String(e.message || e) })) : null,
]);

const textBlocks = [];


// README
if (typeof readme === "string") {
  const hash = sha256(readme);
  const plain = mdToPlain(readme);
  const plainHash = sha256(plain);
  const prevHash = state.readme?.hash;
  // 老 state 没有 plainHash 时，用上一版原文现算（平滑迁移）
  const prevPlainHash =
    state.readme?.plainHash ?? (prevReadme ? sha256(mdToPlain(prevReadme)) : undefined);
  if (firstRun) {
    state.readme = { repoSha: commit?.sha ?? null, hash, plainHash, lines: readme.split("\n").length };
  } else if (prevHash !== hash && prevPlainHash && prevPlainHash === plainHash) {
    // 只有 Markdown 语法/排版变了，纯文本内容一致：不打扰
    console.log("[github] markdown formatting-only change, skipped");
    state.readme = { ...state.readme, repoSha: commit?.sha ?? null, hash, plainHash };
  } else if (prevHash !== hash) {
    const prevPlain = prevReadme ? mdToPlain(prevReadme) : "";
    const d = prevPlain
      ? diffBlocks(prevPlain, plain)
      : {
          added: plain.split("\n").slice(0, 40),
          removed: [],
          startLine: 1,
          totalLines: plain.split("\n").length,
        };
    if (prevPlain && d.added.length === 0 && d.removed.length === 0) {
      // 纯文本完全一致 → 只是排版/符号变了，不推
      console.log("[github] plain text identical, skipped");
      state.readme = { ...state.readme, repoSha: commit?.sha ?? null, hash, plainHash };
      await fs.writeFile(PREV_README, readme, "utf8");
    } else {
      textBlocks.push({
        text: [
          `【README 更新】${GH_REPO}`,
          `${commit?.date ? fmtDate(commit.date) : ""}${commit?.short ? ` · ${commit.short}` : ""}｜+${d.added.length} −${d.removed.length} 行（共 ${d.totalLines} 行，改动从第 ${d.startLine} 行起）`,
          "",
          renderDiff(d),
        ]
          .filter((x) => x !== undefined)
          .join("\n"),
        maxChunks: 3,
      });
      state.readme = { repoSha: commit?.sha ?? null, hash, plainHash, lines: d.totalLines };
    }
  } else if (commit?.sha && state.readme?.repoSha && commit.sha !== state.readme.repoSha) {
    // 有提交但 README 没变：只记一行，不打扰
    console.log(`[github] commit ${commit.short} touched other files only`);
    state.readme.repoSha = commit.sha;
  }
  await fs.writeFile(PREV_README, readme, "utf8");
} else {
  console.log(`[github] readme skipped: ${readme?.error ?? "GH_REPO not set"}`);
  state.readme = state.readme || {};
  if (commit && !commit.error) state.readme.repoSha = commit.sha;
}

// X
if (Array.isArray(tweets) && tweets.length) {
  const newest = tweets.reduce((a, b) => (gt(b.id, a.id) ? b : a), tweets[0]);
  const prevId = state.x?.lastTweetId;
  if (!state.x) {
    state.x = { screenName: X_USER, lastTweetId: newest.id };
  } else if (!prevId || gt(newest.id, prevId)) {
    const fresh = tweets.filter((t) => gt(t.id, prevId)).slice(0, 3);
    const lines = [`【X 更新】@${X_USER} ${fresh.length} 条新推`];
    for (const t of fresh) {
      lines.push(`· ${fmtDate(t.date)}\n  ${t.text.slice(0, 260)}\n  ${t.url}`);
    }
    textBlocks.push({ text: lines.join("\n"), maxChunks: 2 });
    state.x = { screenName: X_USER, lastTweetId: newest.id };
  }
} else if (tweets?.error) {
  console.log(`[x] skipped: ${tweets.error}`);
}

if (firstRun || FORCE) {
  textBlocks.push({
    text: [
      "【监控已启动】只看 README 内容变化 + X 新推",
      `GitHub：${GH_REPO || "未配置"}`,
      `　README ${typeof readme === "string" ? `${readme.length} 字 / ${readme.split("\n").length} 行` : "读取失败"}`,
      `　最新提交 ${commit?.short ?? "-"} ${commit?.message ?? ""}`,
      `X：${X_USER ? `@${X_USER}` : "未配置"}`,
      "有更新会把变更内容直接发给你（纯文字，不带附件）。",
    ].join("\n"),
    maxChunks: 2,
  });
}

// 立即把当前 README 全文发一遍（手动触发用，纯文字分包）
if (process.env.SEND_README_NOW === "1" && typeof readme === "string") {
  const plain = mdToPlain(readme);
  textBlocks.push({
    text: [
      `【README 当前内容】${GH_REPO}｜原文 ${readme.length} 字｜已转纯文本`,
      plain,
    ].join("\n\n"),
    maxChunks: 12,
  });
}

state.updatedAt = new Date().toISOString();

const queued = textBlocks.flatMap((b) => chunkText(b.text, 1800, b.maxChunks ?? 3));

if (DRY) {
  console.log("[dry-run] 拟发送 " + queued.length + " 条：");
  queued.forEach((c, i) => console.log(`\n--- #${i + 1} (${c.length} 字) ---\n${c}`));
  if (!queued.length) console.log("(无新内容)");
} else {
  for (const chunk of queued) {
    const id = await qqSendText(chunk);
    console.log(`[send] text ok id=${id} len=${chunk.length}`);
    await new Promise((r) => setTimeout(r, 1200));
  }
  if (!queued.length) console.log("[send] no change");
}

await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2) + "\n", "utf8");
console.log(`[state] -> ${STATE_FILE}`);
