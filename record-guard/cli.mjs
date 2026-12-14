#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readLedger, check, planMerge } from './lib.mjs';

const usage = `record-guard

  node cli.mjs check <ledger.jsonl> [--json]
  node cli.mjs merge <base.jsonl> <source.jsonl> [--dry-run | --out <merged.jsonl>] [--json]

merge 默认预览。指定 --out 时，仅在无冲突时创建新文件。`;

function printCheck(file, report) {
  console.log(`文件 ${path.basename(file)} · ${report.rows} 条`);
  console.log(`坏行 ${report.badLines} · 重复 seq ${report.dupSeq} · seq 倒退 ${report.seqRegression} · 无效 seq ${report.invalidSeq}`);
  console.log(`重复 mid ${report.dupMid} · 无效 mid ${report.invalidMid} · 缺 mid ${report.noMid}`);
  console.log(`缺有效时间 ${report.noTs} · 时间倒退 ${report.tsRegression} · 空正文 ${report.emptyText}`);
  console.log(`seq 缺口 ${report.seqGaps.length} 处`);
  for (const gap of report.seqGaps.slice(0, 5)) {
    console.log(`  ${gap.from} → ${gap.to} 缺 ${gap.missing} 条`);
  }
  for (const issue of report.issues.slice(0, 5)) console.log(`  ${JSON.stringify(issue)}`);
}

function printMerge(report, out) {
  console.log(`基准 ${report.baseRows} 条 · 来源 ${report.sourceRows} 条 · 候选 ${report.recovered.length} 条 · 重复 ${report.duplicates.length} 条`);
  console.log(`冲突 ${report.conflicts.length} 项 · 剩余 seq 缺口 ${report.remainingGaps.length} 处`);
  for (const conflict of report.conflicts.slice(0, 5)) console.log(`  ${JSON.stringify(conflict)}`);
  if (out) console.log(`已写入 ${out}`);
  else console.log(report.canWrite ? '预览完成' : '请先核对冲突再生成恢复文件');
}

function writeRecovery(out, rows) {
  const content = rows.map((row) => JSON.stringify(row) + '\n').join('');
  const folder = fs.mkdtempSync(path.join(path.dirname(out), '.record-guard-'));
  const temporary = path.join(folder, 'recovered.jsonl');
  try {
    fs.writeFileSync(temporary, content, { encoding: 'utf8', flag: 'wx' });
    fs.copyFileSync(temporary, out, fs.constants.COPYFILE_EXCL);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    fs.rmdirSync(folder);
  }
}

function main([command, ...args]) {
  if (!command || command === '-h' || command === '--help' || args.includes('--help')) {
    console.log(usage);
    return 0;
  }
  if (command !== 'check' && command !== 'merge') throw new Error(usage);

  const options = { json: { type: 'boolean' } };
  if (command === 'merge') {
    options['dry-run'] = { type: 'boolean' };
    options.out = { type: 'string' };
  }
  const { positionals, values } = parseArgs({ args, options, allowPositionals: true });
  const [base, source] = positionals;

  if (command === 'check') {
    if (positionals.length !== 1) throw new Error(usage);
    const { rows, bad } = readLedger(base);
    const report = check(rows, bad);
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else printCheck(base, report);
    const damaged = report.badLines || report.dupSeq || report.seqRegression || report.invalidSeq
      || report.dupMid || report.invalidMid || report.seqGaps.length;
    return damaged ? 3 : 0;
  }

  if (positionals.length !== 2 || values.out === '') throw new Error(usage);
  const { rows, report } = planMerge(readLedger(base), readLedger(source));
  const out = values['dry-run'] ? undefined : values.out;
  const written = report.canWrite && out ? out : undefined;
  if (written) writeRecovery(written, rows);
  if (values.json) console.log(JSON.stringify(report, null, 2));
  else printMerge(report, written);
  return report.canWrite ? 0 : 3;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error.code === 'EEXIST' ? '输出路径已有文件，请指定一个新路径。' : error.message);
  process.exitCode = 2;
}
