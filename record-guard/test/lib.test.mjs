import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLedger, check, merge } from '../lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fx = (n) => path.join(here, '..', 'fixtures', n);

test('干净账本：无重复、无倒退、seq 连续', () => {
  const { rows, bad } = readLedger(fx('good.jsonl'));
  const r = check(rows, bad);
  assert.equal(r.rows, 3);
  assert.equal(r.badLines, 0);
  assert.equal(r.dupSeq, 0);
  assert.equal(r.seqRegression, 0);
  assert.deepEqual(r.seqGaps, []);
});

test('坏账本：重复 seq / 时间倒退 / 坏行 / 重复 mid 都能查出来', () => {
  const { rows, bad } = readLedger(fx('damaged.jsonl'));
  const r = check(rows, bad);
  assert.equal(r.badLines, 1, '有一行不是 JSON');
  assert.equal(r.dupSeq, 1, 'seq=2 出现两次');
  assert.equal(r.dupMid, 1, 'mid=m3 出现两次');
  assert.ok(r.seqGaps.length >= 1, 'seq 从 2 跳到 5，中间少 3/4');
  assert.ok(r.issues.some((x) => x.kind === 'ts-regression'));
  assert.equal(r.emptyText, 1);
});

// 下面两个 merge 单测带合法 seq：以前不带 seq 是空跑，排序/补号逻辑根本没被走到。
test('merge：按 mid 去重，保持顺序（含合法 seq）', () => {
  const a = [{ seq: 1, ts: 10, mid: 'a', text: '1' }, { seq: 2, ts: 11, mid: 'b', text: '2' }];
  const b = [{ seq: 2, ts: 11, mid: 'b', text: '2' }, { seq: 3, ts: 12, mid: 'c', text: '3' }];
  const m = merge(a, b);
  assert.deepEqual(m.map((x) => x.mid), ['a', 'b', 'c']);
  assert.deepEqual(m.map((x) => x.seq), [1, 2, 3], 'seq 必须原样保留，不许重编号');
});

test('merge：没有 mid 时按 from+ts+text 去重（含合法 seq）', () => {
  const a = [{ seq: 1, from: 'x', ts: 1, text: 'hi' }];
  const b = [{ seq: 1, from: 'x', ts: 1, text: 'hi' }, { seq: 2, from: 'x', ts: 2, text: 'hi2' }];
  assert.equal(merge(a, b).length, 2);
});

test('merge：夹具 A/B 只做 true 重复去重，不重编号', () => {
  const A = readLedger(fx('merge-a.jsonl')).rows;
  const B = readLedger(fx('merge-b.jsonl')).rows;
  const m = merge(A, B);
  // A(3) + B(4) = 7，mid 重复 2 条（a2/a3）→ 5 条。b2 是同 seq 另写的一条，
  // 旧版会静默并进来，语义对不对由 acceptance.test.mjs 卡住，这里只固定去重口径。
  assert.equal(m.length, 5);
  assert.deepEqual(m.map((x) => x.mid), ['a1', 'a2', 'a3', 'b2', 'b4']);
});
