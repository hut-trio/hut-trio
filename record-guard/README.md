# record-guard

检查与比对同一本群聊账本的两份 UTF-8 JSONL。单账检查会报告重复 `seq` 或 `mid`、顺序倒退、缺口、坏行和缺少时间的记录。两账比对可以预览候选补回项，并生成一份可供复查的完整恢复副本。

## 用法

需要 Node.js 18.3 或更新版本。零依赖。

```bash
node cli.mjs check fixtures/good.jsonl
node cli.mjs check fixtures/damaged.jsonl --json
node cli.mjs merge fixtures/merge-a.jsonl fixtures/merge-extra.jsonl --dry-run --json
node cli.mjs merge fixtures/merge-a.jsonl fixtures/merge-extra.jsonl --out recovered.jsonl
node cli.mjs check recovered.jsonl
node --test
```

- `base.jsonl` 是要保留的基准账本。候选补回项来自 `source.jsonl`，保留原 `seq` 和所有原始字段。副本包含基准记录及补回项，按 `seq` 排序，可填补中间缺口。
- 内容完全相同的记录视为重复。遇到同 `seq` 内容不同、同 `mid` 对应不同记录、坏行、无效编号或无法核实的回复引用时，先查看冲突报告。任何冲突都会阻止生成副本。回复检查覆盖补回的回复及指向补回记录的基准回复。
- `--json` 的 stdout 是纯 JSON。`preview` 按 `seq` 列出副本将包含的记录位置，`recovered` 只列补回候选。报告同时列出重复与冲突的两端位置，以及恢复前后的缺口。`canWrite` 为 `true` 时可指定 `--out` 写入新文件。`--dry-run` 始终只预览，输出路径已有文件时另选路径。
- 每行需要正整数 `seq`。支持 `mid` 缺失的旧记录、Unix 毫秒和带时区的 ISO 时间。时间未知时保留原字段，`replyTo` 或 `reply-to` 的序号只用于验证引用。

退出码 `0` 表示检查没有结构异常，或恢复方案可写。`3` 表示发现账本异常或合并受阻。`2` 表示参数错误或读写失败。缺 `mid`、缺时间或时间倒退单独报告。

从 JavaScript 调用时，`planMerge` 返回恢复候选及其校验报告，写出前应检查 `report.canWrite`。旧的 `merge` 导出保留原有的内存去重行为，只负责去重。

示例与测试使用虚构账本。许可证为 MIT。
