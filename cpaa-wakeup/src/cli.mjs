#!/usr/bin/env node
// cpaa-wakeup / src/cli.mjs
// 命令行入口：只用公开 API，不偷偷读别的目录。
//
//   node src/cli.mjs --mem-dir ./demo/mem                 生成并落盘到 <mem-dir>/wake.md
//   node src/cli.mjs --mem-dir ./demo/mem --if-idle 60 --session <会话文件>
//   node src/cli.mjs --mem-dir ./demo/mem --dry-run ./dry         试运行：只写候选包，不碰生产
//   node src/cli.mjs --mem-dir ./demo/mem --note "留一句"       写便条
//   node src/cli.mjs --mem-dir ./demo/mem --show                看最近便条
//   node src/cli.mjs --mem-dir ./demo/mem --void               作废最近一张
//
// 退出码：0 成功；3 被拦（锁／不够闲／已是最新）；2 参数错。

import path from 'node:path'
import fs from 'node:fs'
import {
  CODE,
  buildWake,
  generate,
  noteDirOf,
  noteSection,
  readNotes,
  writeNote,
  voidNote,
} from './wake-core.mjs'

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) {
      out._.push(a)
      continue
    }
    const key = a.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) out[key] = true
    else {
      out[key] = next
      i++
    }
  }
  return out
}

function die(msg, code = CODE.ARG) {
  console.error(msg)
  process.exit(code)
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const memDir = args['mem-dir'] ? path.resolve(String(args['mem-dir'])) : ''
  if (!memDir) die('缺 --mem-dir <目录>：这是唯一必须给的参数。')
  const now = args.now ? Number(args.now) : Date.now()
  const noteDir = noteDirOf(memDir)

  // 便条子命令：写完就退，不碰醒来包
  if (args.note !== undefined) {
    const text = args.note === true ? '' : String(args.note)
    const r = writeNote({ dir: noteDir, text, now, ttlDays: args['ttl-days'] ? Number(args['ttl-days']) : 7 })
    if (!r.ok) {
      console.log('便条是空的，没写。空着也算一条。')
      return CODE.OK
    }
    console.log(`便条已留：${text}`)
    console.log(`文件：${path.relative(memDir, r.file)}  到期：${r.expires}`)
    return CODE.OK
  }
  if (args.show) {
    const { notes, skipped } = readNotes({ dir: noteDir, now })
    if (!notes.length) console.log(skipped.length ? `（没有可认的，${skipped.length} 张已过期/作废）` : '（一张都没有）')
    for (const n of notes.slice(0, 8)) console.log(`到期 ${n.expires} · ${n.text}`)
    return CODE.OK
  }
  if (args.void) {
    const { notes } = readNotes({ dir: noteDir, now })
    if (!notes.length) {
      console.log('没有可作废的便条。')
      return CODE.OK
    }
    const r = voidNote({ dir: noteDir, file: notes[0].file })
    console.log(r.ok ? `已作废：${notes[0].text}` : `作废失败：${r.reason}`)
    return CODE.OK
  }

  if (args['audit-dir'] !== undefined) die('--audit-dir 已改名 --dry-run <目录>。')
  const dryRunDir = args['dry-run'] ? path.resolve(String(args['dry-run'])) : null
  const outFile = args.out ? path.resolve(String(args.out)) : path.join(memDir, 'wake.md')
  const prevFile = args['no-backup'] ? null : path.join(memDir, 'wake.prev.md')
  const stateFile = path.join(memDir, '.wake-state.json')

  const idle = args['if-idle']
    ? { sessionFile: args.session ? path.resolve(String(args.session)) : null, idleSec: Number(args['if-idle']) || 60, stateFile }
    : null

  if (args.plan) {
    // 只出内容，不落盘：方便别人接自己的宿主
    const built = buildWake({ memDir, now, who: args.who })
    if (args.json) {
      console.log(JSON.stringify({ sections: built.sections, missing: built.missing, bytes: built.bytes }, null, 2))
      return CODE.OK
    }
    process.stdout.write(built.markdown)
    return CODE.OK
  }

  const r = generate({
    memDir,
    now,
    who: args.who ? String(args.who) : '',
    outFile,
    prevFile,
    dryRunDir,
    auditLog: args['audit-log'] ? path.resolve(String(args['audit-log'])) : undefined,
    idle,
    force: !!args.force,
    stateFile: dryRunDir ? null : stateFile,
  })

  if (r.code === CODE.SKIP) {
    const why = r.reason === 'locked' ? `锁被占（持有者 pid ${r.holder || '未知'}）` : r.reason === 'too-busy' ? `不够闲：${r.idleSec}s < ${r.needSec}s` : r.reason === 'up-to-date' ? '已是最新（mtime 不旧于数据源）' : r.reason || '跳过'
    console.log(`skip: ${why}`)
    return CODE.SKIP
  }
  if (r.dryRun) {
    console.log(`试运行（未写生产包）：${dryRunDir}`)
    console.log(`节：${r.sections.join(' / ')}  缺件：${r.missing.length}  ${r.bytes} 字节`)
    return CODE.OK
  }
  console.log(`已生成 ${path.relative(memDir, outFile)}  ${r.bytes} 字节  节：${r.sections.join(' / ')}  缺件：${r.missing.length}`)
  if (r.auditLog) console.log(`审计已记：${path.relative(memDir, r.auditLog)}`)
  if (fs.existsSync(noteDir)) {
    const sec = noteSection({ dir: noteDir, now })
    if (sec) console.log(sec.trimEnd())
  }
  return CODE.OK
}

process.exit(main())

