# qq-watch

Watch a GitHub repo's `README.md` and an X account, then push the **content itself** to QQ — plain text only, no attachments.

主要用途：把「某个仓库的 README 又更新了」和「某个 X 账号发了新推」变成 QQ 里能直接读的消息。
QQ 不渲染 Markdown，所以发出去之前会把 Markdown 全部清洗成纯文本。

## 特性

- **README 变更 → 只发变更块**：`+`/`-` 行 + 时间 / sha / 行数，单条 1800 字、最多 3 条
- **格式变化不打扰**：对原文和清洗后的纯文本各算一次哈希，只有纯文本真变了才推
- **X 新推 → 摘要 + 链接**：每轮最多 3 条
- 同一轮的多条更新合并发送，降低 QQ 主动消息频控压力
- 需要全文时手动触发 `send_readme`：转纯文本后按 1800 字分包，最多 12 条
- 零第三方依赖（只有本地走代理时才需要 `undici`）

## 清洗规则

标题 `#`、粗斜体 `**` `*` `_`、行内代码反引号、代码围栏与语言名、引用 `>`、无序列表 `-` → `·`、
表格竖线、分隔线、`[!CAUTION]` 之类告示标记、HTML 标签、`![图](url)` 与 `[文](url)`（转成「文（url）」）。

## 数据源

| 源 | 接口 | 说明 |
|---|---|---|
| README | `raw.githubusercontent.com/{owner}/{repo}/{branch}/README.md` | 直接拿原文，做哈希比对 |
| 提交信息 | `api.github.com/repos/{owner}/{repo}/commits?per_page=1` | 只用来标注时间 / sha |
| X | `api.fxtwitter.com/2/profile/{user}/statuses` | 免费免登录；官方 syndication 是旧缓存，Nitter 普遍被反爬挡死，实测都不可用 |

## 配置

监控目标走环境变量，不写进代码：

| 变量 | 必填 | 说明 |
|---|---|---|
| `QQ_APPID` | 是 | QQ 机器人 AppID |
| `QQ_SECRET` | 是 | QQ 机器人 AppSecret |
| `QQ_TARGET` | 是 | `c2c:OPENID`（私聊）或 `group:OPENID`（群聊） |
| `GH_REPO` | 二选一 | 要盯的仓库，`owner/repo` |
| `X_USER` | 二选一 | 要盯的 X 账号，不带 `@` |

`GH_REPO` 和 `X_USER` 至少要设一个。可选：`GH_BRANCH`（默认 `main`）、`GITHUB_TOKEN`（提高 API 限额）、
`HTTPS_PROXY` / `HTTP_PROXY`、`DIFF_TEXT_LIMIT`、`FORCE_NOTIFY`、`SEND_README_NOW`、`DRY_RUN`、`README_FILE`。

## 部署（GitHub Actions）

1. 新建仓库，把本仓库推上去
2. Settings → Secrets and variables → Actions
   - **Secrets**：`QQ_APPID`、`QQ_SECRET`、`QQ_TARGET`，以及 `GH_REPO`、`X_USER`、`GH_BRANCH`（可选）
   - 监控目标也放 Secrets：公开仓库里 Variables 是明文，等于把目标公开；Secrets 加密、不进日志、fork 读不到
3. Actions → `qq-watch` → Run workflow
   - 想立刻拿到当前 README 全文：把 `send_readme` 勾成 `true`
   - 想看推送格式：把 `force` 勾成 `true`

状态（`state.json` / `readme.prev.md`）通过 Actions cache 跨轮续命，**不提交进仓库**——
既不会把被监控仓库的 README 副本留痕在公开仓库里，也不产生噪音提交。

## 能不能"一直跑"：Actions 的边界

| 限制 | 影响 |
|---|---|
| 单 job 最长 **6 小时** | 不能常驻 WebSocket，只能"定时跑一次、跑完就退出" |
| cron 最小 **5 分钟**，实际常延迟 5–20 分钟 | 分钟级监控够用，不是秒级 |
| 私有仓库 **2000 分钟/月**，每个 job 至少按 1 分钟计费 | 10 分钟档 ≈ 4320 分钟/月会超；公开仓库不计数，所以本仓库默认 `*/10` |
| 仓库 60 天无活动会停用 schedule | 本仓库的 `.github/workflows/keepalive.yml` 每月留一次提交维持调度（状态走 cache 不提交，所以需要它） |

**结论**：只做监控推送不需要"一直跑"，Actions 够用；要机器人 7×24 在线聊天才需要 VPS。

## 本地调试

```bash
npm i undici                        # 仅本地：让 Node 走系统代理
DRY_RUN=1 node watch.mjs            # 只看会发什么
SEND_README_NOW=1 node watch.mjs    # 真发当前 README 全文
README_FILE=./test.md DRY_RUN=1 node watch.mjs   # 用本地文件验证 diff
```

`DRY_RUN=1` 会打印每条消息的字数和内容，不会真的调 QQ 接口。

## 坑

- **主动消息频控**：机器人主动推送（用户没先说话）有次数限制，超了接口返回频控错误。所以合批 + 只在真有变化时发 + 单轮最多 3 条。
- **README 可能很大**：常规只发变更块；要全文就手动触发 `send_readme`，注意分包数量与频控。
- **X 源是第三方镜像**：某轮抓取失败会跳过 X 只推 README，不会整体失败。
- 纯代码提交不打扰。

## 想更实时

- **Cloudflare Workers + Cron Triggers**：免费、最小 1 分钟、状态放 KV，比 Actions 更合适。
- **VPS**（Oracle 免费 ARM / 腾讯轻量）：需要机器人常驻在线时再用。

## License

MIT

