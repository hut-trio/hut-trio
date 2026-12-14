// cpaa-wakeup / test/wake-core.test.mjs — node test/wake-core.test.mjs
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  acquireLock,
  buildWake,
  checkIdle,
  CODE,
  generate,
  noteDirOf,
  noteSection,
  readNotes,
  recentFiles,
  releaseLock,
  tailText,
  voidNote,
  writeNote,
  writeWake,
} from '../src/wake-core.mjs'

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wake-test-'))
const put = (d, n, b) => fs.writeFileSync(path.join(d, n), b, 'utf8')
const T0 = 1735689600000 // 2025-01-01
let total = 0
let pass = 0
const ok = (name, fn) => {
  total++
  try {
    fn()
    pass++
    console.log('PASS ' + name)
  } catch (e) {
    console.log('FAIL ' + name + ' — ' + e.message)
    process.exitCode = 1
  }
}

// ---- 原有 9 条：生成内容 ----
ok('空目录不崩，给出「空的」而不是报错', () => {
  const d = mk()
  const r = buildWake({ memDir: d, now: T0 })
  assert.match(r.markdown, /现在是空的/)
  assert.equal(r.bytes > 0, true)
})

ok('有交接卡就进包', () => {
  const d = mk()
  put(d, 'handoff.md', '- 现在在做：整理说明书')
  const r = buildWake({ memDir: d, now: T0 })
  assert.match(r.markdown, /## 交接卡/)
  assert.match(r.markdown, /整理说明书/)
})

ok('日记只取尾部（状态卡通常在最后）', () => {
  const d = mk()
  put(d, 'journal.md', 'A'.repeat(3000) + '\n最后一行：等人回来接')
  const r = buildWake({ memDir: d, now: T0 })
  assert.match(r.markdown, /等人回来接/)
  assert.equal(/A{900}/.test(r.markdown), false)
})

ok('缺的文件记进 missing，不算失败', () => {
  const d = mk()
  put(d, 'handoff.md', '- 只有这一份')
  const r = buildWake({ memDir: d, now: T0 })
  assert.deepEqual(r.missing.length, 3)
  assert.equal(r.sections.includes('交接卡'), true)
})

ok('总预算会被守住', () => {
  const d = mk()
  put(d, 'handoff.md', 'x'.repeat(5000))
  const r = buildWake({ memDir: d, now: T0, plan: { totalBudget: 800 } })
  assert.equal(r.bytes < 2000, true)
})

ok('输出里不出现记忆目录的绝对路径（脱敏底线）', () => {
  const d = mk()
  put(d, 'handoff.md', '- 一条普通的交接')
  put(d, 'other.md', '# 别的文件')
  const r = buildWake({ memDir: d, now: T0 })
  assert.equal(r.markdown.includes(d), false)
  assert.equal(r.markdown.includes(os.tmpdir()), false)
})

ok('最近动过：按 mtime 倒序，只给文件名', () => {
  const d = mk()
  put(d, 'old.md', 'old')
  put(d, 'new.md', 'new')
  const t = Date.now()
  fs.utimesSync(path.join(d, 'old.md'), t / 1000 - 7200, t / 1000 - 7200)
  fs.utimesSync(path.join(d, 'new.md'), t / 1000, t / 1000)
  const list = recentFiles(d, { days: 3, max: 5 })
  assert.equal(list[0].name, 'new.md')
  assert.equal(list[0].path.includes(d), true) // 内部有路径，渲染时不用
})

ok('写文件是原子的：写完能读回、没有 .tmp 残留', () => {
  const d = mk()
  const out = path.join(d, 'sub', 'wake.md')
  writeWake(out, '# 包\n')
  assert.equal(fs.readFileSync(out, 'utf8'), '# 包\n')
  assert.equal(fs.readdirSync(path.join(d, 'sub')).some((n) => n.endsWith('.tmp')), false)
})

ok('tailText 在标点处断，不切半个字', () => {
  const t = tailText('前\n中间一段\n最后一句', 8)
  assert.equal(t.includes('最后'), true)
})

// ---- 新增：① 锁 ----
ok('锁：同一时刻只有一只拿得到', () => {
  const d = mk()
  const lock = path.join(d, '.lock')
  const a = acquireLock(lock, { waitMs: 300 })
  assert.equal(a.ok, true)
  const b = acquireLock(lock, { waitMs: 200 })
  assert.equal(b.ok, false) // 持有者还活着，等不到
  assert.equal(b.holder, process.pid)
  releaseLock(lock)
  assert.equal(fs.existsSync(lock), false)
})

ok('锁：陈旧锁（pid 已死）会被清掉，接着能拿到', () => {
  const d = mk()
  const lock = path.join(d, '.lock')
  fs.writeFileSync(lock, JSON.stringify({ pid: 999999, at: new Date().toISOString() }))
  const r = acquireLock(lock, { waitMs: 1000 })
  assert.equal(r.ok, true)
  assert.equal(r.cleared, 1)
  releaseLock(lock)
  assert.equal(fs.readdirSync(d).some((n) => n.includes('.stale')), false)
})

ok('锁：超时不硬等，返回 ok=false 带实测等待', () => {
  const d = mk()
  const lock = path.join(d, '.lock')
  acquireLock(lock)
  const t = Date.now()
  const r = acquireLock(lock, { waitMs: 250, sleepMs: 50 })
  assert.equal(r.ok, false)
  assert.equal(Date.now() - t >= 200, true)
  releaseLock(lock)
})

ok('锁：releaseLock 不删别人的锁', () => {
  const d = mk()
  const lock = path.join(d, '.lock')
  fs.writeFileSync(lock, JSON.stringify({ pid: 999998 }))
  assert.equal(releaseLock(lock), false)
  assert.equal(fs.existsSync(lock), true)
})

// ---- 新增：② 便条 ----
ok('便条：写了能读回，首行是 expires', () => {
  const d = mk()
  const dir = noteDirOf(d)
  const w = writeNote({ dir, text: '今天的光是斜的', now: T0 })
  assert.equal(w.ok, true)
  const raw = fs.readFileSync(w.file, 'utf8')
  assert.match(raw.split('\n')[0], /^expires: \d{4}-\d{2}-\d{2}$/)
  const { notes } = readNotes({ dir, now: T0 })
  assert.equal(notes[0].text, '今天的光是斜的')
})

ok('便条：空的不写，也不算错', () => {
  const d = mk()
  assert.equal(writeNote({ dir: noteDirOf(d), text: '   ', now: T0 }).ok, false)
})

ok('便条：过期的只跳过，不报错', () => {
  const d = mk()
  const dir = noteDirOf(d)
  writeNote({ dir, text: '旧的一句', now: T0, ttlDays: 1 })
  const later = T0 + 3 * 86400000
  const { notes, skipped } = readNotes({ dir, now: later })
  assert.equal(notes.length, 0)
  assert.equal(skipped[0].reason, 'expired')
  assert.match(noteSection({ dir, now: later }), /过期/)
})

ok('便条：作废后不认，原文件留着', () => {
  const d = mk()
  const dir = noteDirOf(d)
  const w = writeNote({ dir, text: '写偏了', now: T0 })
  const v = voidNote({ dir, file: path.basename(w.file) })
  assert.equal(v.ok, true)
  assert.match(noteSection({ dir, now: T0 }), /自己作废/)
  assert.equal(fs.existsSync(w.file + '.void'), true)
})

ok('便条：没有便条时老老实实说没有', () => {
  const d = mk()
  assert.match(noteSection({ dir: noteDirOf(d), now: T0 }), /没有就是没有/)
})

// ---- 新增：③ if-idle ----
ok('if-idle：会话刚动过就跳过', () => {
  const d = mk()
  const sess = path.join(d, 's.jsonl')
  fs.writeFileSync(sess, 'x')
  const r = checkIdle({ sessionFile: sess, idleSec: 60, now: Date.now() })
  assert.equal(r.skip, true)
  assert.equal(r.reason, 'too-busy')
})

ok('if-idle：够闲就放行；生成过同一版就跳过', () => {
  const d = mk()
  const sess = path.join(d, 's.jsonl')
  fs.writeFileSync(sess, 'x')
  const old = Date.now() / 1000 - 600
  fs.utimesSync(sess, old, old)
  const st = path.join(d, '.state.json')
  const first = checkIdle({ sessionFile: sess, idleSec: 60, stateFile: st, now: Date.now() })
  assert.equal(first.skip, false)
  fs.writeFileSync(st, JSON.stringify({ lastSessionMtime: fs.statSync(sess).mtimeMs }))
  const again = checkIdle({ sessionFile: sess, idleSec: 60, stateFile: st, now: Date.now() })
  assert.equal(again.skip, true)
  assert.equal(again.reason, 'already-generated')
})

// ---- 新增：④ 审计模式 + 编排 ----
ok('if-idle 探针：能整个换掉「最近活动时间」的来源', () => {
  const d = mk()
  const sess = path.join(d, 's.jsonl')
  fs.writeFileSync(sess, 'x') // 会话文件刚动过 → 本来是 too-busy
  const now = Date.now()
  const r = checkIdle({
    sessionFile: sess,
    idleSec: 60,
    now,
    probe: ({ sessionFile }) => ({ mtimeMs: now - 900000, how: 'session:' + path.basename(sessionFile) }),
  })
  assert.equal(r.skip, false)
  assert.equal(r.idleSec, 900)
  assert.equal(r.source, 'session:s.jsonl')
})

ok('if-idle 探针：说 skip 就带理由跳过；抛错当拦下（fail-closed）', () => {
  const d = mk()
  const sess = path.join(d, 's.jsonl')
  fs.writeFileSync(sess, 'x')
  const a = checkIdle({ sessionFile: sess, idleSec: 1, now: Date.now(), probe: () => ({ skip: true, reason: 'probe:still-typing' }) })
  assert.equal(a.skip, true)
  assert.equal(a.reason, 'probe:still-typing')
  const b = checkIdle({
    sessionFile: sess,
    idleSec: 1,
    now: Date.now(),
    probe: () => {
      throw new Error('盘没挂上')
    },
  })
  assert.equal(b.skip, true)
  assert.equal(b.reason, 'probe-error')
  assert.match(b.error, /盘没挂上/)
})

// ---- 新增：⑤ 试运行 + 编排 ----
ok('dry-run：只写试运行目录，生产包一个字节不动', () => {
  const d = mk()
  put(d, 'handoff.md', '- 一条交接')
  const out = path.join(d, 'wake.md')
  writeWake(out, 'OLD-CONTENT')
  const before = fs.readFileSync(out, 'utf8')
  const dry = path.join(d, 'dry')
  const r = generate({ memDir: d, now: T0, outFile: out, dryRunDir: dry })
  assert.equal(r.code, CODE.OK)
  assert.equal(r.written, false)
  assert.equal(fs.readFileSync(out, 'utf8'), before)
  assert.equal(fs.existsSync(path.join(dry, 'wake-pack.json')), true)
})

ok('generate：写盘 + 备份上一版 + 记状态，锁不残留', () => {
  const d = mk()
  put(d, 'handoff.md', '- 新的一条交接')
  const out = path.join(d, 'wake.md')
  const prev = path.join(d, 'wake.prev.md')
  writeWake(out, 'OLD')
  // 生产包要比数据源旧，才该重写（造出「数据更新了」的真实情形）
  const past = Date.now() / 1000 - 600
  fs.utimesSync(out, past, past)
  const st = path.join(d, '.state.json')
  const r = generate({ memDir: d, now: T0, outFile: out, prevFile: prev, stateFile: st })
  assert.equal(r.written, true)
  assert.match(fs.readFileSync(out, 'utf8'), /新的一条交接/)
  assert.equal(fs.readFileSync(prev, 'utf8'), 'OLD')
  assert.equal(fs.existsSync(path.join(d, '.wake.lock')), false)
  assert.equal(typeof JSON.parse(fs.readFileSync(st, 'utf8')).generatedAt, 'string')
})

ok('generate：已是最新就不重写，force 才写', () => {
  const d = mk()
  const out = path.join(d, 'wake.md')
  put(d, 'handoff.md', '- 内容')
  const future = Date.now() + 60000
  writeWake(out, 'FRESH')
  fs.utimesSync(out, future / 1000, future / 1000)
  const r1 = generate({ memDir: d, now: T0, outFile: out })
  assert.equal(r1.code, CODE.SKIP)
  assert.equal(r1.reason, 'up-to-date')
  assert.equal(fs.readFileSync(out, 'utf8'), 'FRESH')
  const r2 = generate({ memDir: d, now: T0, outFile: out, force: true })
  assert.equal(r2.written, true)
})

// ---- 新增（0.2.1）：③ probe 注入点 / sources 回执 / ④ JSONL 审计 ----
ok('probe：按阶段被调，section 带来源回执', () => {
  const d = mk()
  put(d, 'handoff.md', '- 一条交接')
  put(d, 'journal.md', Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 行`).join('\n'))
  const seen = []
  buildWake({ memDir: d, now: T0, probe: (e) => seen.push(e) })
  const stages = seen.map((e) => e.stage)
  assert.equal(stages.includes('section'), true)
  assert.equal(stages[stages.length - 1], 'done')
  const sec = seen.filter((e) => e.stage === 'section')
  assert.equal(sec.every((e) => typeof e.file === 'string' && e.chars > 0), true)
})

ok('probe：探针自己抛错，主流程照跑（不许带塌）', () => {
  const d = mk()
  put(d, 'handoff.md', '- 一条交接')
  let calls = 0
  const r = buildWake({
    memDir: d,
    now: T0,
    probe: () => {
      calls++
      throw new Error('probe boom')
    },
  })
  assert.equal(calls > 0, true)
  assert.match(r.markdown, /一条交接/)
})

ok('sources：取尾部的段，行号从尾部算（fromLine > 1）', () => {
  const d = mk()
  put(d, 'journal.md', Array.from({ length: 60 }, (_, i) => `行 ${i + 1} ` + 'x'.repeat(30)).join('\n'))
  const r = buildWake({ memDir: d, now: T0 })
  const j = r.sources.find((s) => s.file === 'journal.md')
  assert.equal(!!j, true)
  assert.equal(j.fromLine > 1, true)
  assert.equal(j.toLine, 60)
  assert.equal(j.truncated, true)
})

ok('audit：真写后追加一行 JSONL，字段齐全', () => {
  const d = mk()
  put(d, 'handoff.md', '- 一条交接')
  const out = path.join(d, 'wake.md')
  const log = path.join(d, 'audit.jsonl')
  const r = generate({ memDir: d, now: T0, outFile: out, force: true, auditLog: log })
  assert.equal(r.written, true)
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n')
  assert.equal(lines.length, 1)
  const rec = JSON.parse(lines[0])
  assert.equal(rec.action, 'write')
  assert.equal(rec.out, 'wake.md')
  assert.equal(rec.bytes > 0, true)
  assert.equal(Array.isArray(rec.sources), true)
  assert.equal(typeof rec.pid, 'number')
})

ok('audit：只追加不改旧行；试运行与跳过都不记', () => {
  const d = mk()
  put(d, 'handoff.md', '- 一条交接')
  const out = path.join(d, 'wake.md')
  const log = path.join(d, 'audit.jsonl')
  generate({ memDir: d, now: T0, outFile: out, force: true, auditLog: log })
  generate({ memDir: d, now: T0, outFile: out, force: true, auditLog: log })
  assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 2)

  const log2 = path.join(d, 'audit2.jsonl')
  const dry = generate({ memDir: d, now: T0, outFile: out, dryRunDir: path.join(d, 'dry'), auditLog: log2 })
  assert.equal(dry.written, false)
  assert.equal(fs.existsSync(log2), false)

  const log3 = path.join(d, 'audit3.jsonl')
  const skip = generate({ memDir: d, now: T0, outFile: out, auditLog: log3 }) // 已是最新
  assert.equal(skip.code, CODE.SKIP)
  assert.equal(fs.existsSync(log3), false)
})

ok('audit：auditLog=false 关掉，一行都不写', () => {
  const d = mk()
  put(d, 'handoff.md', '- 一条交接')
  const out = path.join(d, 'wake.md')
  generate({ memDir: d, now: T0, outFile: out, force: true, auditLog: false })
  assert.equal(fs.existsSync(path.join(d, '.wake-audit.jsonl')), false)
})

console.log(`\n${pass}/${total} PASS`)

