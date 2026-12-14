// 独立验收：这些用例卡的是「合并语义」，不是「能跑」。
// 说明：当前目录里 lib.mjs / cli.mjs 还是原作者 0.1.0 原版（云云的新接口还没合进来），
// 所以本文件按设计会红：红了才说明「空跑不算过」，绿了才说明新接口真的落地。
// 谁改 lib.mjs / cli.mjs 谁负责让它变绿；不许改这里的断言去迁就实现。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const fx = (n) => path.join(here, '..', 'fixtures', n);
const cli = path.join(here, '..', 'cli.mjs');
const tmp = path.join(here, '.tmp');

// 不用管道接子进程输出（沙箱下会 EPERM），stdout/stderr 直接落文件。
function run(...args) {
  fs.mkdirSync(tmp, { recursive: true });
  const tag = Math.random().toString(36).slice(2, 8);
  const outFile = path.join(tmp, `out-${tag}.txt`);
  const errFile = path.join(tmp, `err-${tag}.txt`);
  const ofd = fs.openSync(outFile, 'w');
  const efd = fs.openSync(errFile, 'w');
  let code;
  try {
    code = spawnSync(process.execPath, [cli, ...args], { stdio: ['ignore', ofd, efd] }).status;
  } finally {
    fs.closeSync(ofd);
    fs.closeSync(efd);
  }
  return { code, stdout: fs.readFileSync(outFile, 'utf8'), stderr: fs.readFileSync(errFile, 'utf8') };
}

function report(stdout, what) {
  try {
    return JSON.parse(stdout);
  } catch {
    assert.fail(`${what}：stdout 不是 JSON（新接口没实现或输出被别的东西混进去了）:\n${stdout.slice(0, 400)}`);
  }
}

// ---- 回归：老能力不许丢 ----

test('回归 check：干净账本 exit=0', () => {
  const r = run('check', fx('good.jsonl'));
  assert.equal(r.code, 0, r.stderr);
});

test('回归 check：坏账本 exit=3', () => {
  const r = run('check', fx('damaged.jsonl'));
  assert.equal(r.code, 3, '坏账本必须报 3，不能静默 0');
});

// ---- 验收：新合并语义 ----

test('验收 merge A B --dry-run --json：报冲突、canWrite=false', () => {
  const r = run('merge', fx('merge-a.jsonl'), fx('merge-b.jsonl'), '--dry-run', '--json');
  const j = report(r.stdout, 'merge --dry-run --json');
  assert.ok(Array.isArray(j.conflicts), '报告里必须有 conflicts 数组');
  assert.equal(j.conflicts.length, 1, `同 seq 冲突应恰好 1 处，实际 ${JSON.stringify(j.conflicts)}`);
  assert.equal(j.conflicts[0].seq, 2, '冲突应落在 seq=2（A 是 a2，B 是 b2）');
  assert.equal(j.canWrite, false, '有未决冲突时 canWrite 必须是 false');
});

test('验收 merge：同 seq 冲突不进合并输出，--out 拒绝落盘', () => {
  fs.mkdirSync(tmp, { recursive: true });
  const out = path.join(tmp, `merged-${Math.random().toString(36).slice(2, 8)}.jsonl`);
  const r = run('merge', fx('merge-a.jsonl'), fx('merge-b.jsonl'), '--out', out, '--json');
  assert.equal(fs.existsSync(out), false, '有冲突还落了盘，等于把冲突写进正本');
  assert.notEqual(r.code, 0, '有冲突必须非 0 退出');
});

test('验收 merge：唯一且有依据的缺行按原 seq 补进，canWrite=true', () => {
  const r = run('merge', fx('merge-a.jsonl'), fx('merge-extra.jsonl'), '--dry-run', '--json');
  const j = report(r.stdout, 'merge --dry-run --json（补缺行）');
  assert.deepEqual(j.conflicts, [], '这条不该有冲突');
  assert.equal(j.canWrite, true, '无冲突时应允许 --out');
  const rows = j.candidates || j.merged || j.preview;
  assert.ok(Array.isArray(rows), '报告里必须有候选行（candidates / merged / preview 之一）');
  const seqs = rows.map((x) => x.seq).sort((a, b) => a - b);
  assert.deepEqual(seqs, [1, 2, 3, 4, 5], `补缺行后应是 1..5，实际 ${seqs}`);
});
