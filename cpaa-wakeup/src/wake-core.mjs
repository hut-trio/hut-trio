// cpaa-wakeup / src/wake-core.mjs
// 「醒来包」生成核心：把散在目录里的记忆碎片，压成一段新会话能在几分钟内读完的上下文。
// 契约语义由原作者定义，这里只做可移植化：不写死任何路径、不读任何账号、不改写原文。
// 零依赖，Node 18+。
//
// 0.2.0 补上四块（接口按原作者 2026-12-07 给的来）：
//   ① 跨进程锁：openSync 'wx' 建锁，陈旧锁先改名 .stale 再删，锁只包写盘那一段
//   ② 便条：notes/ 下一张一个文件，首行 expires，过期只跳过不报错
//   ③ --if-idle：会话文件不够闲就不生成
//   ④ --audit-dir：只写候选包/元数据，不碰生产包

import fs from 'node:fs'
import path from 'node:path'

export const DEFAULT_PLAN = {
  // 按优先级从小到大；越靠前越先被放进包里
  sources: [
    { name: 'handoff', file: 'handoff.md', label: '交接卡', maxChars: 1200 },
    { name: 'journal', file: 'journal.md', label: '上一轮的状态', maxChars: 900, tail: true },
    { name: 'pending', file: 'pending.md', label: '等人回来接', maxChars: 600 },
    { name: 'tasks', file: 'task-digest.md', label: '任务摘要', maxChars: 800 },
  ],
  recentDays: 3,
  recentMax: 5,
  totalBudget: 6000,
}

export const CODE = { OK: 0, ARG: 2, SKIP: 3 }

export function readText(p) {
  try {
    return fs.readFileSync(p, 'utf8')
  } catch {
    return ''
  }
}

function readJson(p, fb = null) {
  try {
    return JSON.parse(readText(p))
  } catch {
    return fb
  }
}

// 取文末若干字（状态卡通常写在最后）
export function tailText(s, maxChars) {
  const t = String(s || '').trim()
  if (t.length <= maxChars) return t
  const cut = t.slice(-maxChars)
  const nl = cut.indexOf('\n')
  return (nl > 0 ? cut.slice(nl + 1) : cut).trim()
}

function clip(s, n) {
  const t = String(s || '').trim()
  return t.length <= n ? t : t.slice(0, n).trimEnd() + '…'
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

function ymd(ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function hhmm(ms) {
  const d = new Date(ms)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function stamp(ms) {
  const d = new Date(ms)
  if (!Number.isFinite(d.getTime())) return '时间不明'
  return `${ymd(d.getTime())} ${hhmm(d.getTime())}`
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    /* 环境不支持就算了，退化成立即重试 */
  }
}

function pidAlive(pid) {
  const n = Number(pid) || 0
  if (!n || n === process.pid) return false
  try {
    process.kill(n, 0)
    return true
  } catch (e) {
    return !!(e && e.code === 'EPERM')
  }
}

// 扫描目录：按 mtime 取最近的若干 .md（只报文件名，不报绝对路径）
export function recentFiles(dir, { days = 3, max = 5, now = Date.now(), exclude = [] } = {}) {
  const out = []
  let names
  try {
    names = fs.readdirSync(dir)
  } catch {
    return out
  }
  const skip = new Set(exclude)
  for (const n of names) {
    if (!n.toLowerCase().endsWith('.md')) continue
    if (skip.has(n)) continue
    const p = path.join(dir, n)
    let st
    try {
      st = fs.statSync(p)
    } catch {
      continue
    }
    if (!st.isFile()) continue
    if (now - st.mtimeMs > days * 24 * 3600 * 1000) continue
    out.push({ name: n, path: p, mtimeMs: st.mtimeMs, size: st.size })
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return out.slice(0, max)
}

// ---- ① 跨进程锁 -------------------------------------------------------
// 同一时刻只许一只写醒来包。锁只包「写盘」那一段，别把生成也锁进去。
// 陈旧判定两条：超过 staleMs，或持有者 pid 已经不在了。清锁时先改名再删，
// 免得把别人刚建的新锁误删。
export function acquireLock(lockPath, { waitMs = 25000, staleMs = 30000, sleepMs = 150 } = {}) {
  const deadline = Date.now() + waitMs
  let cleared = 0
  for (;;) {
    try {
      const fd = fs.openSync(lockPath, 'wx')
      try {
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }))
      } finally {
        fs.closeSync(fd)
      }
      return { ok: true, cleared, waitedMs: waitMs - Math.max(0, deadline - Date.now()) }
    } catch (e) {
      if (e.code !== 'EEXIST') throw new Error(`lock-unwritable:${e.code || e.message}`)
      let st = null
      try {
        st = fs.statSync(lockPath)
      } catch {
        continue
      }
      const holder = Number((readJson(lockPath, {}) || {}).pid) || 0
      const tooOld = Date.now() - st.mtimeMs > staleMs
      const dead = holder > 0 && holder !== process.pid && !pidAlive(holder)
      if (tooOld || dead) {
        const staleName = `${lockPath}.stale.${Date.now()}`
        try {
          fs.renameSync(lockPath, staleName)
          fs.unlinkSync(staleName)
          cleared += 1
        } catch {
          /* 别人刚抢走，继续下一轮 */
        }
        continue
      }
      if (Date.now() >= deadline) {
        return { ok: false, cleared, holder, waitedMs: waitMs }
      }
      sleepSync(sleepMs)
    }
  }
}

export function releaseLock(lockPath) {
  const o = readJson(lockPath, null)
  if (!o || Number(o.pid) === process.pid) {
    try {
      fs.unlinkSync(lockPath)
      return true
    } catch {
      return false
    }
  }
  return false // 不是自己的锁，不动
}

// 原子写：先写临时文件再改名，失败不留半份
export function writeWake(file, markdown) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, markdown, 'utf8')
  try {
    fs.renameSync(tmp, file)
  } catch (e) {
    try {
      fs.unlinkSync(tmp)
    } catch {}
    throw e
  }
  return file
}

// ---- ② 便条 -----------------------------------------------------------
// 一张便条一个文件：notes/<时间戳>.md，首行 expires: YYYY-MM-DD，空行后是正文。
// 过期只跳过，不算错；作废就是把文件改名成 .void（原样留着，不删）。
export function noteDirOf(memDir) {
  return path.join(memDir, 'notes')
}

export function writeNote({ dir, text, ttlDays = 7, now = Date.now() }) {
  const body = String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!body) return { ok: false, reason: 'empty' }
  const file = path.join(dir, `${ymd(now).replace(/-/g, '')}-${hhmm(now).replace(':', '')}-${process.pid}.md`)
  const expires = ymd(now + ttlDays * 24 * 3600 * 1000)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, `expires: ${expires}\n\n${body}\n`, 'utf8')
  return { ok: true, file, expires }
}

function parseNoteFile(file) {
  const raw = readText(file)
  const nl = raw.indexOf('\n')
  const first = nl >= 0 ? raw.slice(0, nl) : raw
  const m = /^expires:\s*(\d{4}-\d{2}-\d{2})/i.exec(first.trim())
  const body = (nl >= 0 ? raw.slice(nl + 1) : '').trim()
  // 写入时间从文件名取：YYYYMMDD-HHMM[SS]
  let at = NaN
  const fm = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/.exec(path.basename(file))
  if (fm) {
    at = new Date(Number(fm[1]), Number(fm[2]) - 1, Number(fm[3]), Number(fm[4]), Number(fm[5])).getTime()
  }
  return { expires: m ? m[1] : '', body, at }
}

// 按文件名倒序（时间戳命名，字典序＝时间序）
export function readNotes({ dir, now = Date.now(), max = 20 } = {}) {
  const live = []
  const skipped = []
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return { notes: live, skipped }
  }
  names.sort().reverse()
  for (const n of names) {
    if (!n.toLowerCase().endsWith('.md') && !n.toLowerCase().endsWith('.void')) continue
    const file = path.join(dir, n)
    const { expires, body, at } = parseNoteFile(file)
    if (n.toLowerCase().endsWith('.void')) {
      skipped.push({ file: n, reason: 'void', body })
      continue
    }
    if (!body) {
      skipped.push({ file: n, reason: 'empty' })
      continue
    }
    if (expires && Date.parse(`${expires}T23:59:59`) < now) {
      skipped.push({ file: n, reason: 'expired', expires, body })
      continue
    }
    live.push({ file: n, path: file, expires, at, text: body })
    if (live.length >= max) break
  }
  return { notes: live, skipped }
}

export function voidNote({ dir, file }) {
  const p = path.join(dir, file)
  if (!fs.existsSync(p)) return { ok: false, reason: 'missing' }
  try {
    fs.renameSync(p, `${p}.void`)
    return { ok: true, file: `${file}.void` }
  } catch (e) {
    return { ok: false, reason: e.message }
  }
}

// 渲染进醒来包：空 / 作废 / 凉了 三种状态都写明白。
// staleDays: 超过就标「凉了」但仍显示；dropDays: 超过就不显示（默认等同 ttl）。
export function noteSection({ dir, now = Date.now(), staleDays = 2 } = {}) {
  const guard = '——读完放心里，不主动说；主人问起时，读得出热就说热，读不出就说读不出。'
  const { notes, skipped } = readNotes({ dir, now })
  const latest = notes[0] || null
  if (latest) {
    const age = now - latest.at
    if (age > staleDays * 86400000) {
      return `（上一轮留的一句 · ${stamp(latest.at)} · 已经凉了，读不出就不用认）\n${clip(latest.text, 300)}\n${guard}\n`
    }
    return `（上一轮留的一句 · ${stamp(latest.at)}）\n${clip(latest.text, 300)}\n${guard}\n`
  }
  const voided = skipped.find((s) => s.reason === 'void')
  if (voided) return `（上一张留话自己作废了：当时写的不作数，这条不用认。）\n${guard}\n`
  const expired = skipped.filter((s) => s.reason === 'expired')
  if (expired.length) {
    return `（有 ${expired.length} 张便条过期了，按规矩不认——没有就是没有。）\n${guard}\n`
  }
  return `（上一轮没留话。空着也是老实话——没有就是没有。）\n${guard}\n`
}

// ---- ③ 空闲判定（--if-idle）-------------------------------------------
// sessionFile 的最后写入时间＝这轮对话最后一次动的时间。
// 不够闲、或这次会话已经生成过（state 里的 lastSessionMtime 不旧），就跳过。
export function checkIdle({ sessionFile = null, idleSec = 0, stateFile = null, now = Date.now(), probe = null } = {}) {
  if (!idleSec) return { skip: false, idleSec: null }

  // ③ 探针：调用方可以把「最近活动时间」整个换掉，不必只认 sessionFile 的 mtime。
  //   返回数字 / {mtimeMs}＝只覆盖时间（how 记来源）；
  //   返回 {skip:true, reason}＝这轮不该动，直接把理由透出来；
  //   抛错＝说不清就先别动（fail-closed，和闸的态度一致）。
  let probed = null
  if (typeof probe === 'function') {
    let r
    try {
      r = probe({ sessionFile, idleSec, now })
    } catch (e) {
      return { skip: true, reason: 'probe-error', error: String((e && e.message) || e || '') }
    }
    if (r && r.skip === true) {
      return {
        skip: true,
        reason: String(r.reason || 'probe-skip'),
        idleSec: Number.isFinite(r.idleSec) ? r.idleSec : null,
        needSec: idleSec,
      }
    }
    if (typeof r === 'number' && r > 0) probed = { mtimeMs: r, how: 'probe' }
    else if (r && Number(r.mtimeMs) > 0) probed = { mtimeMs: Number(r.mtimeMs), how: String(r.how || 'probe') }
  }

  let mtimeMs = probed ? probed.mtimeMs : 0
  if (!mtimeMs) {
    if (!sessionFile) return { skip: false, idleSec: null }
    let st = null
    try {
      st = fs.statSync(sessionFile)
    } catch {
      return { skip: false, idleSec: null, reason: 'no-session-file' }
    }
    mtimeMs = st.mtimeMs
  }
  const idle = (now - mtimeMs) / 1000
  if (idle < idleSec) {
    return { skip: true, reason: 'too-busy', idleSec: Math.round(idle), needSec: idleSec }
  }
  if (stateFile) {
    const prev = Number((readJson(stateFile, {}) || {}).lastSessionMtime) || 0
    if (prev >= mtimeMs) return { skip: true, reason: 'already-generated', idleSec: Math.round(idle) }
  }
  return { skip: false, idleSec: Math.round(idle), sessionMtime: mtimeMs, source: probed ? probed.how : 'session-file' }
}

// ---- ④ 试运行（--dry-run）---------------------------------------------
// 只把候选包/元数据写进试运行目录；生产包、公共包、状态文件一律不动。
export function writeAuditPack({ dir, pack, meta }) {
  fs.mkdirSync(dir, { recursive: true })
  const packFile = path.join(dir, 'wake-pack.json')
  const metaFile = path.join(dir, 'wake-meta.json')
  if (pack) fs.writeFileSync(packFile, JSON.stringify(pack, null, 2), 'utf8')
  if (meta) fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2), 'utf8')
  return { packFile, metaFile }
}

// ---- ⑤ 真写后的 JSONL 审计 --------------------------------------------
// 每真写一次追加一行，不覆盖、不改旧行。只记事实，不记正文。
export function appendAuditLine(file, rec) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8')
  return file
}

export function defaultAuditLog(memDir) {
  return path.join(memDir, '.wake-audit.jsonl')
}

// ---- 编排：生成 + 落盘 ------------------------------------------------
/**
 * 生成一包并（可选）落盘。锁只包写盘那一段。
 * @param {object} o
 * @param {string} o.memDir      记忆目录（唯一必须给的东西）
 * @param {string} [o.outFile]   生产包路径（不传＝不落盘，只返回内容）
 * @param {string} [o.prevFile]  上一版备份路径（不传＝不备份）
 * @param {number} [o.now]
 * @param {object} [o.plan]
 * @param {string} [o.who]
 * @param {string} [o.dryRunDir] 试运行目录：给了就只写这里，不碰生产
 * @param {object} [o.idle]      {sessionFile, idleSec, stateFile, probe}（probe 可在 checkIdle 里注入活动时间）
 * @param {boolean}[o.force]     忽略「已是最新」的跳过
 * @param {string} [o.stateFile] 记录 lastSessionMtime
 * @param {string|false} [o.auditLog] 真写后的 JSONL 审计路径（默认 <memDir>/.wake-audit.jsonl，false 关闭）
 * @param {function} [o.probe]   探针：每个阶段被调一次，用来测试/观测
 */
export function generate(o = {}) {
  const memDir = o.memDir
  if (!memDir) throw new Error('memDir is required')
  const now = Number(o.now) || Date.now()

  const idle = checkIdle({ ...(o.idle || {}), now })
  if (idle.skip) return { code: CODE.SKIP, ...idle, written: false }

  const excludeNames = [o.outFile, o.prevFile].filter(Boolean).map((f) => path.basename(f))
  const built = buildWake({ ...o, now, excludeNames })
  const dryRunDir = o.dryRunDir || null
  if (dryRunDir) {
    writeAuditPack({ dir: dryRunDir, pack: { generated_at: new Date(now).toISOString(), bytes: built.bytes, sections: built.sections, missing: built.missing, sources: built.sources }, meta: { out_file: null, dry_run: true, tool: 'cpaa-wakeup' } })
    return { code: CODE.OK, ...built, written: false, dryRun: true }
  }

  if (!o.outFile) return { code: CODE.OK, ...built, written: false }

  // 「已是最新」就不重写：别把别人手工补的行冲掉。force 时照写。
  if (!o.force) {
    let prevMs = 0
    try {
      prevMs = fs.statSync(o.outFile).mtimeMs
    } catch {}
    let newest = 0
    for (const src of { ...DEFAULT_PLAN, ...(o.plan || {}) }.sources) {
      try {
        newest = Math.max(newest, fs.statSync(path.join(memDir, src.file)).mtimeMs)
      } catch {}
    }
    if (prevMs && newest && prevMs >= newest) {
      return { code: CODE.SKIP, skip: true, reason: 'up-to-date', ...built, written: false }
    }
  }

  const lockPath = path.join(path.dirname(o.outFile), '.wake.lock')
  const lock = acquireLock(lockPath, o.lockOpts || {})
  if (!lock.ok) return { code: CODE.SKIP, skip: true, reason: 'locked', holder: lock.holder, ...built, written: false }
  const t0 = Date.now()
  try {
    if (o.prevFile) {
      const old = readText(o.outFile)
      if (old) writeWake(o.prevFile, old)
    }
    writeWake(o.outFile, built.markdown)
    if (o.stateFile) {
      fs.mkdirSync(path.dirname(o.stateFile), { recursive: true })
      fs.writeFileSync(o.stateFile, JSON.stringify({ generatedAt: new Date(now).toISOString(), lastSessionMtime: idle.sessionMtime || null, bytes: built.bytes }, null, 1), 'utf8')
    }
  } finally {
    releaseLock(lockPath)
  }
  // 真写之后才记：写失败了不写审计（审计不能比事实乐观）
  let auditLog = null
  if (o.auditLog !== false) {
    const file = typeof o.auditLog === 'string' && o.auditLog ? o.auditLog : defaultAuditLog(memDir)
    try {
      appendAuditLine(file, {
        at: new Date().toISOString(),
        action: 'write',
        out: path.basename(o.outFile),
        bytes: built.bytes,
        chars: built.markdown.length,
        sections: built.sections,
        missing: built.missing,
        sources: built.sources,
        session: o.idle && o.idle.sessionFile ? path.basename(o.idle.sessionFile) : null,
        pid: process.pid,
        ms: Date.now() - t0,
      })
      auditLog = file
    } catch {
      auditLog = null
    }
  }
  return { code: CODE.OK, ...built, written: true, clearedLocks: lock.cleared, auditLog }
}

/**
 * 生成醒来包（纯内容，不落盘）。
 * @param {object} o
 * @param {string} o.memDir   记忆目录（唯一必须给的东西）
 * @param {number} [o.now]    当前时间戳（测试用）
 * @param {object} [o.plan]   覆盖 DEFAULT_PLAN 的部分字段
 * @param {string} [o.who]    这一包是谁的（只作标题用，可空）
 * @returns {{markdown:string, sections:string[], missing:string[], bytes:number}}
 */
export function buildWake(o) {
  const memDir = o && o.memDir
  if (!memDir) throw new Error('memDir is required')
  const now = Number(o.now) || Date.now()
  const plan = { ...DEFAULT_PLAN, ...(o.plan || {}) }
  const sections = []
  const missing = []
  const sources = []
  const probe = typeof o.probe === 'function' ? o.probe : null
  const fire = (evt) => {
    if (!probe) return
    try {
      probe(evt)
    } catch {
      // 探针自己出错不能带塌主流程
    }
  }
  let used = 0

  const date = new Date(now)
  const stampLine = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`

  const head = [`# 醒来包${o.who ? ' · ' + o.who : ''}`, '', `> 生成于 ${stampLine}。读到这一行，说明新会话已经接上了。`]

  for (const src of plan.sources) {
    const p = path.join(memDir, src.file)
    const raw = readText(p)
    if (!raw.trim()) {
      missing.push(src.file)
      fire({ stage: 'missing', file: src.file, label: src.label })
      continue
    }
    const body = src.tail ? tailText(raw, src.maxChars) : clip(raw, src.maxChars)
    if (!body) {
      missing.push(src.file)
      fire({ stage: 'missing', file: src.file, label: src.label })
      continue
    }
    const budget = plan.totalBudget - used
    if (budget <= 120) {
      missing.push(src.file)
      fire({ stage: 'budget', file: src.file, label: src.label, budget })
      break
    }
    const piece = body.length > budget ? clip(body, budget) : body
    sections.push(`## ${src.label}\n\n${piece}`)
    used += piece.length
    const totalLines = raw.split('\n').length
    const pieceLines = piece.split('\n').length
    const span = {
      label: src.label,
      file: src.file,
      totalLines,
      // 取尾部时行号是「末 N 行」；整段截断时从第 1 行起
      fromLine: src.tail ? Math.max(1, totalLines - pieceLines + 1) : 1,
      toLine: src.tail ? totalLines : pieceLines,
      chars: piece.length,
      truncated: piece.length < body.length || body.length < raw.length,
    }
    sources.push(span)
    fire({ stage: 'section', ...span })
  }

  const srcFiles = plan.sources.map((s) => s.file)
  const recent = recentFiles(memDir, { days: plan.recentDays, max: plan.recentMax, now, exclude: [...srcFiles, ...(o.excludeNames || [])] })
  if (recent.length) {
    sections.push('## 最近动过\n\n' + recent.map((r) => `- ${r.name}`).join('\n'))
  }

  if (!sections.length) {
    sections.push('## 现在是空的\n\n目录里还没有可用的记忆文件。这份包是空的，不是出错了。')
  }

  const markdown = [...head, ...sections.map((s) => s.trimEnd() + '\n')].join('\n') + '\n'
  const bytes = Buffer.byteLength(markdown)
  const out = {
    markdown,
    sections: sections.map((s) => s.split('\n')[0].replace(/^## /, '')),
    missing,
    sources,
    bytes,
  }
  fire({ stage: 'done', bytes, sections: out.sections.length, missing: missing.length })
  return out
}
