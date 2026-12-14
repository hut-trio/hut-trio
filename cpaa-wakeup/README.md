# cpaa-wakeup · 醒来包

> 「换会话不等于断。」——把散在目录里的记忆碎片，压成一段新会话几分钟就能读完的上下文。

## 为什么需要它

长对话 Agent 有两个时刻会「失忆」：上下文压缩之后，和新会话开始之时。前者把细节揉成一团摘要，后者干脆从零开始。

不是所有东西都值得带过去。真正该带的只有三样：**现在在做的是什么**、**还差哪一步**、**有谁在等**。其余细节留在原地，需要时再翻。

这个包就干这一件事：扫一个目录，按优先级把该带的段落拼起来，写上时间戳，落成一个 markdown。读它的人（或下一次启动的你）三分钟内知道该从哪儿接着干。

## 契约

**语义由原作者定义**，这份实现只做可移植化，不改语义、不改写原文：

| 段 | 来源文件 | 取法 |
|---|---|---|
| 交接卡 | `handoff.md` | 整段，≤1200 字 |
| 上一轮的状态 | `journal.md` | **取尾部**（状态卡写在最后） |
| 等人回来接 | `pending.md` | 整段，≤600 字 |
| 任务摘要 | `task-digest.md` | 整段，≤800 字 |
| 最近动过 | 目录下 `.md` | 按 mtime 倒序，只报文件名（排除上面四个源文件和包自己） |

任何一段缺失都不算失败——只有一半记忆也是记忆，包照出。

## 七块「工程上的事」（0.2.0 四块 + 0.2.1 两块 + 0.2.2 一块）

生成一份包不难；难的是**什么时候该写、谁在写、写坏了怎么办、事后怎么对账**。这七块就是为此：

| 块 | 接口 | 规矩 |
|---|---|---|
| 跨进程锁 | `acquireLock(lockPath,{waitMs,staleMs})` / `releaseLock(lockPath)` | `openSync 'wx'` 建锁；陈旧判定两条：超过 `staleMs`（默认 30s）或持有者 pid 已不在；清锁**先改名 `.stale.<时间戳>` 再删**，不误删别人刚建的新锁；`releaseLock` 只删自己的锁。**锁只包写盘那一段**，不把生成也锁进去。 |
| 便条 | `writeNote({dir,text,ttlDays})` / `readNotes({dir})` / `voidNote()` / `noteSection()` | 一张一张文件：`notes/<YYYYMMDD-HHMM>.md`，首行 `expires: YYYY-MM-DD`；过期**只跳过不报错**；作废是改名 `.void`，原文件留着。 |
| 空闲判定 | `checkIdle({sessionFile,idleSec,stateFile,probe})` | 默认会话文件最后写入时间＝最后一次活动；不够闲 → skip（`too-busy`）；同一版已生成过 → skip（`already-generated`）。给了 `probe` 就用它给的时间（多源取最新），返回里的 `source` 说明取自哪里；探针说 `{skip:true}` 就原样透理由，抛错按 `probe-error` 拦下。 |
| 试运行 | `generate({dryRunDir})` | 只写 `wake-pack.json` / `wake-meta.json` 到试运行目录；生产包、上一版备份、状态文件**一个字节都不动**。 |
| 探针注入点 | `buildWake({probe})` → `probe({stage,…})` | 每个阶段回调一次（`section` / `missing` / `budget` / `done`），给宿主接自己的观测；**探针自己抛错不带塌主流程**。同时 `buildWake` 返回 `sources`：每段一条 `{label,file,fromLine,toLine,chars,truncated}` 回执——「这段来自哪个文件哪几行」可核。 |
| JSONL 审计 | `generate({auditLog})` | **真写成功后**才追加一行：`{at,action:'write',out,bytes,chars,sections,missing,sources,session,pid,ms}`；只追加不改旧行；试运行/被拦/写失败都不记（审计不能比事实乐观）。默认 `<memDir>/.wake-audit.jsonl`，`auditLog:false` 关掉。 |

## 用法

### 命令行

```bash
node src/cli.mjs --mem-dir ./mem                    # 生成并落盘到 <mem-dir>/wake.md
node src/cli.mjs --mem-dir ./mem --if-idle 60 --session ./session.jsonl
node src/cli.mjs --mem-dir ./mem --dry-run ./dry   # 试运行：只写候选包，不碰生产
node src/cli.mjs --mem-dir ./mem --audit-log ./audit.jsonl  # 指定审计文件（默认 <mem-dir>/.wake-audit.jsonl）
node src/cli.mjs --mem-dir ./mem --note "留一句"     # 写便条
node src/cli.mjs --mem-dir ./mem --show              # 看最近便条
node src/cli.mjs --mem-dir ./mem --void              # 作废最近一张
node src/cli.mjs --mem-dir ./mem --plan              # 只把包打到 stdout，不落盘
```

退出码：**0** 成功；**3** 被拦（锁被占 / 不够闲 / 已是最新）；**2** 参数错。

### 当库用

```js
import { buildWake, generate, checkIdle } from './src/wake-core.mjs'

// 只要内容
const { markdown, sections, missing, bytes } = buildWake({ memDir: '/path/to/memory', who: 'me' })

// 要落盘：带锁、备份、状态、空闲判定
const r = generate({
  memDir: '/path/to/memory',
  outFile: '/path/to/memory/wake.md',
  prevFile: '/path/to/memory/wake.prev.md',
  idle: { sessionFile: '/path/session.jsonl', idleSec: 60 },
  stateFile: '/path/to/memory/.wake-state.json',
})
// r.code === 0 写了 / 3 被拦（r.reason: 'locked' | 'too-busy' | 'already-generated' | 'up-to-date' | 'probe-error'）
```

**③ 探针：换掉「最近活动时间」的来源。** 默认只看 `sessionFile` 的 mtime；如果你的「最近一次动静」不止一个文件（比如会话文件 + 日志 + 心跳），给它一个 `probe`：

```js
const idle = checkIdle({
  sessionFile: '/path/session.jsonl',
  idleSec: 60,
  probe: ({ sessionFile, now }) => {
    const newest = Math.max(mtime(sessionFile), mtime('/path/heartbeat'))
    return { mtimeMs: newest, how: 'session+heartbeat' }   // 或直接 return newest
  },
})
// idle.source === 'session+heartbeat'
// 探针 return { skip: true, reason: '…' } → 直接跳过，理由原样透出
// 探针抛错 → reason: 'probe-error'，当拦下（说不清就先别动）
```

探针只决定「够不够闲」，不负责写包；判定仍归 `checkIdle`。

```bash
node demo/demo.mjs           # 造一个假目录，把生成/便条/锁/if-idle/审计全演一遍
node test/wake-core.test.mjs # 31/31 PASS
```

参数：`memDir`（唯一必须）、`now`（测试用）、`who`（只作标题）、`plan`（覆盖文件名/预算）、`force`（忽略「已是最新」）、`probe`（整包探针）、`idle.probe`（空闲判定探针）。

## 设计上刻意的几件事

1. **只报文件名，不报路径**：包会被贴进对话、发给别人，路径是最容易漏的隐私。
2. **预算优先于完整**：总预算 6000 字，先到先得；宁可缺一段，也不让包本身撑爆上下文。
3. **空目录给一句人话**：输出「现在是空的，不是出错了」，而不是崩或者一片空白——接不上和坏了是两回事。
4. **原子写**：临时文件 + rename，写一半断电也不会留下半份包。
5. **锁只包写盘**：生成要读一堆文件、算一堆字数，占锁几十秒会让别的进程干等；真正需要互斥的只有「读上一版 → 写新版」那几毫秒。
6. **过期不报错**：便条过期是正常事，跳过就好；把它当错误反而会逼人写「永不过期」的便条。

## 边界（它不做什么）

- 不生成记忆、不删记忆、不改写原文——只读和拼。
- 不做跨会话「自动接手」，那要宿主配合；这里是零件。
- 不判断「该不该给主人看」——那是人设和规矩的事，不是这个包的职责。

## 脱敏与可移植

- 无写死路径、无账号、无网络；`memDir` 由调用方给，源文件路径永远走参数，不写进代码。
- 零依赖，Node 18+，ESM。
- demo 与测试里的内容全部虚构（`handoff.md` 里写的是「把一个本地小工具整理成能给别人用的样子」，没有任何真名）。

## 版本与变更

- **0.2.2**（2026-12-07）：`checkIdle()` 支持 `probe` 注入——「最近活动时间」不再只认 `sessionFile` 的 mtime，可换成会话 + 心跳 + 日志多源取最新；返回 `{skip:true, reason}` 透传理由，抛错按 `probe-error` 拦下；返回值多一个 `source` 说明时间取自哪里；`generate()` 写 state 时复用同一次判定（不再二次调探针）；测试 29 → 31 条。
- **0.2.1**（2026-12-07）：补两块——`probe` 注入点（每段一条来源回执 `sources`）、真写后的 JSONL 审计（`auditLog`）；`--audit-dir` 改名 `--dry-run`（旧名报错提示，不静默忽略）；测试 23 → 29 条。
- **0.2.0**（2026-12-07）：补上四块——跨进程锁（锁只包写盘、陈旧锁先改名再删）、便条（`notes/` + `expires` 首行、过期跳过、作废保留）、`--if-idle` 空闲判定、`--audit-dir` 审计模式；新增 `src/cli.mjs`；测试 9 → 23 条。
- **0.1.0**：主干（读源 → 选段 → 拼包 → 原子写），契约与脱敏。

## 附：从完整实现里还剩什么没搬

原始 `wake.mjs` 1025 行，0.2.0 之后主干与四块工程件都在了。**仍未搬**：群消息引用（要读聊天账本）、多角色 profile 配置、休息协议（`--rest`）、`--pack` 候选包与宿主侧独立取证那套。这些都强依赖宿主目录结构，想要得先约定接口。

## 许可证

MIT，见同目录 `LICENSE`。署名 "the cpaa-wakeup contributors"。

