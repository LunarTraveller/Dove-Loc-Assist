# Minimal Data Repo Example

公开示例资料仓库模板，用于验证“仅克隆代码仓库 + 独立资料目录”时的 ParaTranz-autofill-2.0 首次启动与校对流程。

## 目录结构

- `data-manifest.json`：资料版本清单（`schemaVersion`、`dataVersion`、`updatedAt`、`minProgramVersion`）
- `翻译规范.txt`：必填，校对权威规则
- `术语本.json`：可选，基础术语 JSON 数组
- `翻译记忆/已确认译法.jsonl`：可选，项目级已确认术语
- `翻译记忆/翻译记忆.jsonl`：可选，项目级翻译记忆
- `汉化参考/已有汉化/` 与 `汉化参考/原版汉化/`：可选，按同名同键检索的本地化参考树

## 快速使用

```bash
node scripts/pta-cli.mjs setup --data-repo ./examples/minimal-data-repo
```

网关会按 `data-manifest.json` 检查版本兼容性（当前 `minDataVersion` 默认为 `1.0.0`），并在修改规范、术语本或记忆文件后自动按文件 mtime/size 热重载，无需重启 DSH。
