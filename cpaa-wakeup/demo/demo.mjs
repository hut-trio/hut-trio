// cpaa-wakeup / demo/demo.mjs — 从空目录生成一份醒来包，并把四块都演一遍
// 用的全是虚构内容，不碰任何真实记忆。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  acquireLock,
  buildWake,
  checkIdle,
  generate,
  noteDirOf,
  noteSection,
  readNotes,
  releaseLock,
  writeNote,
  writeWake,
} from '../src/wake-core.mjs'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wakeup-demo-'))
const put = (name, body) => fs.writeFileSync(path.join(dir, name), body, 'utf8')
const line = (t) => console.log('\n— ' + t + ' ' + '—'.repeat(Math.max(0, 44 - t.length)))

put('handoff.md', [
  '# 交接卡',
  '',
  '- 现在在做：把一个本地小工具整理成能给别人用的样子。',
  '- 还差：说明书里的「为什么」那一节。',
  '- 需要谁点头：等主人确认目录名。',
].join('\n'))

put('journal.md', [
  '# 日记',
  '',
  '## 2026-01-01',
  '',
  '今天把日志回滚的问题查清楚了：写入方是整文件重写，不是追加。',
  '',
  '## 2026-01-02',
  '',
  '状态卡：收拾好了三件事；还留着一件等人回来接。',
].join('\n'))

put('pending.md', ['- [ ] 把 demo 的假目录也写进说明书', '- [ ] 问一句：许可证用 MIT 行不行'].join('\n'))
put('task-digest.md', ['# 任务摘要', '', '- TK-甲：收尾中（还差说明书）'].join('\n'))

line('① 生成')
const res = buildWake({ memDir: dir, who: 'demo' })
const out = path.join(dir, 'wake.md')
writeWake(out, res.markdown)
console.log('节数 :', res.sections.length, '→', res.sections.join(' / '))
console.log('缺件 :', res.missing.length ? res.missing.join(', ') : '（无）')
console.log('字节 :', res.bytes)

line('② 便条（写一张 / 看一张 / 过期会怎样）')
const notes = noteDirOf(dir)
const w = writeNote({ dir: notes, text: '今天的光是斜的，先记着。' })
console.log('写了 :', path.basename(w.file), '到期', w.expires)
console.log(noteSection({ dir: notes }).trim())
writeNote({ dir: notes, text: '这张是三天前的，应该被跳过。', ttlDays: 1, now: Date.now() - 3 * 86400000 })
const rn = readNotes({ dir: notes })
console.log('可认 :', rn.notes.length, '张；跳过 :', rn.skipped.map((s) => s.reason).join(', '))

line('③ 跨进程锁')
const lock = path.join(dir, '.demo.lock')
console.log('第一只拿到 :', acquireLock(lock, { waitMs: 200 }).ok)
const second = acquireLock(lock, { waitMs: 200 })
console.log('第二只拿到 :', second.ok, '（持有者 pid ' + second.holder + '）')
releaseLock(lock)
console.log('放锁后锁文件还在 :', fs.existsSync(lock))

line('④ if-idle：会话还热着就不生成')
const sess = path.join(dir, 'session.jsonl')
fs.writeFileSync(sess, '{}')
const hot = checkIdle({ sessionFile: sess, idleSec: 60 })
console.log('刚动过 → skip :', hot.skip, '(' + hot.reason + ', ' + hot.idleSec + 's)')
const cold = Date.now() / 1000 - 600
fs.utimesSync(sess, cold, cold)
console.log('闲了 10 分钟 → skip :', checkIdle({ sessionFile: sess, idleSec: 60 }).skip)

line('⑤ 试运行：出包但不碰生产')
const dry = path.join(dir, 'dry')
const before = fs.readFileSync(out, 'utf8')
const g = generate({ memDir: dir, outFile: out, dryRunDir: dry, force: true })
console.log('试运行文件 :', fs.readdirSync(dry).join(' / '))
console.log('生产包没动 :', fs.readFileSync(out, 'utf8') === before, ' written=', g.written)

line('⑥ 探针：每段一条来源回执')
const seen = []
const r2 = generate({ memDir: dir, outFile: path.join(dir, 'wake2.md'), force: true, auditLog: false, probe: (e) => seen.push(e) })
console.log('阶段 :', seen.map((e) => e.stage).join(' / '))
for (const s of r2.sources) console.log('  ·', s.label, '←', s.file + ':' + s.fromLine + '-' + s.toLine, '（' + s.chars + ' 字' + (s.truncated ? '，截过' : '') + '）')

line('⑦ JSONL 审计：真写后追加一行')
const log = path.join(dir, 'audit.jsonl')
const g2 = generate({ memDir: dir, outFile: path.join(dir, 'wake3.md'), force: true, auditLog: log })
const rec = JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n')[0])
console.log('审计行 :', path.basename(g2.auditLog), '×', fs.readFileSync(log, 'utf8').trim().split('\n').length, '行')
console.log('  字段 :', JSON.stringify({ action: rec.action, out: rec.out, bytes: rec.bytes, sections: rec.sections.length, sources: rec.sources.length, ms: rec.ms }))

line('生成的醒来包（前 22 行）')
console.log(res.markdown.split('\n').slice(0, 22).join('\n'))
console.log('\n临时目录 :', dir)

