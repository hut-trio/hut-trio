import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

const lineNumbers = new WeakMap();
const isSeq = (value) => Number.isSafeInteger(value) && value > 0;
const messageId = (row) => typeof row.mid === 'string' && row.mid.trim() ? row.mid : undefined;
const invalidMid = (row) => row.mid != null && typeof row.mid !== 'string';

export function readLedger(file) {
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file));
  const rows = [];
  const bad = [];
  for (const [index, line] of raw.split('\n').entries()) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line, (_key, value) => {
        if (typeof value === 'number' && !Number.isFinite(value)) throw new Error();
        return value;
      });
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error();
      lineNumbers.set(row, index + 1);
      rows.push(row);
    } catch {
      bad.push({ line: index + 1, error: 'invalid-record' });
    }
  }
  return { rows, bad, totalLines: rows.length + bad.length };
}

function timestamp(row) {
  for (const value of [row.ts, row.time]) {
    if (Number.isSafeInteger(value) && value > 0) return value;
    if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/i.test(value)) {
      const milliseconds = Date.parse(value);
      if (Number.isFinite(milliseconds)) return milliseconds;
    }
  }
  return undefined;
}

function gaps(sortedSeqs) {
  const result = [];
  for (let index = 1; index < sortedSeqs.length; index++) {
    const from = sortedSeqs[index - 1];
    const to = sortedSeqs[index];
    if (to > from + 1) result.push({ from, to, missing: to - from - 1 });
  }
  return result;
}

export function check(rows, bad = []) {
  const issues = bad.map(({ line }) => ({ kind: 'bad-line', line }));
  const seqs = new Map();
  const mids = new Set();
  let lastSeq = 0;
  let lastTs = -Infinity;
  let noTs = 0;
  let noMid = 0;
  let emptyText = 0;

  for (const [index, row] of rows.entries()) {
    const line = lineNumbers.get(row) ?? index + 1;
    const { seq } = row;
    if (isSeq(seq)) {
      if (seqs.has(seq)) issues.push({ kind: 'dup-seq', seq, line, first: seqs.get(seq) });
      else seqs.set(seq, line);
      if (seq < lastSeq) issues.push({ kind: 'seq-regression', seq, line, last: lastSeq });
      lastSeq = Math.max(lastSeq, seq);
    } else {
      issues.push({ kind: 'invalid-seq', line });
    }

    const mid = messageId(row);
    if (mid === undefined) noMid++;
    else if (mids.has(mid)) issues.push({ kind: 'dup-mid', mid, line });
    else mids.add(mid);
    if (invalidMid(row)) issues.push({ kind: 'invalid-mid', line });

    const ts = timestamp(row);
    if (ts === undefined) noTs++;
    else {
      if (ts < lastTs) issues.push({ kind: 'ts-regression', ts, line });
      lastTs = Math.max(lastTs, ts);
    }
    if (!String(row.text ?? '').trim() && !row.file) emptyText++;
  }

  const count = (kind) => issues.filter((issue) => issue.kind === kind).length;
  return {
    rows: rows.length,
    badLines: bad.length,
    dupSeq: count('dup-seq'),
    seqRegression: count('seq-regression'),
    invalidSeq: count('invalid-seq'),
    dupMid: count('dup-mid'),
    invalidMid: count('invalid-mid'),
    tsRegression: count('ts-regression'),
    noMid,
    noTs,
    emptyText,
    seqGaps: gaps([...seqs.keys()].sort((a, b) => a - b)),
    issues: issues.slice(0, 50),
  };
}

function replyTargets(row) {
  return [row.replyTo, row['reply-to']]
    .filter((value) => value != null && value !== '' && value !== 0)
    .map((value) => typeof value === 'object' ? value : { seq: value })
    .map(({ seq, mid }) => ({
      seq: typeof seq === 'string' && /^\d+$/.test(seq) ? Number(seq) : seq,
      mid,
    }));
}

export function planMerge(base, source) {
  const bySeq = new Map();
  const byMid = new Map();
  const recovered = [];
  const duplicates = [];
  const conflicts = [];

  for (const [ledger, input] of [['base', base], ['source', source]]) {
    for (const { line } of input.bad ?? []) conflicts.push({ kind: 'bad-line', ledger, line });
    for (const [index, row] of input.rows.entries()) {
      const { seq } = row;
      const mid = messageId(row);
      const location = { ledger, line: lineNumbers.get(row) ?? index + 1, seq };
      if (!isSeq(seq) || invalidMid(row)) {
        conflicts.push({ kind: !isSeq(seq) ? 'invalid-seq' : 'invalid-mid', ...location });
        continue;
      }

      const sameSeq = bySeq.get(seq);
      if (sameSeq && isDeepStrictEqual(sameSeq.row, row)) {
        const match = { ...location, first: sameSeq.location };
        duplicates.push(match);
        if (ledger === 'base') conflicts.push({ kind: 'duplicate-base-row', ...match });
        continue;
      }
      const sameMid = byMid.get(mid);
      if (sameSeq) conflicts.push({ kind: 'seq-conflict', ...location, first: sameSeq.location });
      if (sameMid) conflicts.push({ kind: 'mid-conflict', ...location, first: sameMid.location });
      if (sameSeq || sameMid) continue;

      const entry = { row, location };
      bySeq.set(seq, entry);
      if (mid !== undefined) byMid.set(mid, entry);
      if (ledger === 'source') recovered.push(entry);
    }
  }

  const recoveredSeqs = new Set(recovered.map(({ row }) => row.seq));
  for (const { row, location } of bySeq.values()) {
    const targets = replyTargets(row);
    if (location.ledger === 'base' && !targets.some(({ seq }) => recoveredSeqs.has(seq))) continue;
    const unverified = targets.some(({ seq, mid }) => {
      const target = bySeq.get(seq);
      return !target || seq >= row.seq || (mid != null && messageId(target.row) !== mid);
    });
    if (unverified || new Set(targets.map(({ seq }) => seq)).size > 1) {
      conflicts.push({ kind: 'unverified-reply', ...location });
    }
  }

  const sortedSeqs = [...bySeq.keys()].sort((a, b) => a - b);
  return {
    rows: sortedSeqs.map((seq) => bySeq.get(seq).row),
    report: {
      baseRows: base.rows.length,
      sourceRows: source.rows.length,
      outputRows: sortedSeqs.length,
      preview: sortedSeqs.map((seq) => bySeq.get(seq).location),
      recovered: recovered.map(({ location }) => location).sort((a, b) => a.seq - b.seq),
      duplicates,
      conflicts,
      baseGaps: check(base.rows).seqGaps,
      remainingGaps: gaps(sortedSeqs),
      canWrite: conflicts.length === 0,
    },
  };
}

export function merge(a, b) {
  // Keep the original in-memory deduplication API for existing callers.
  // Use planMerge to validate a candidate recovery before writing it.
  const seen = new Set();
  return [...a, ...b].filter((row) => {
    const key = row.mid || `${row.from}|${row.ts}|${row.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
