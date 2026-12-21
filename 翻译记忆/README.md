# 翻译记忆使用说明

本目录保存跨会话的翻译结论，用来保持术语、专名、语气和旧译法的一致性。本地文件不会扩大模型上下文窗口；使用时只检索相关条目，不要把整个文件或整个资料库一次载入。

翻译规则以 [`../翻译规范.txt`](../翻译规范.txt) 为权威，资料仍按以下顺序参考：优先“已有汉化”，名词优先 `术语本.json`，最后“原版汉化”。本目录是用户确认过的项目增量；具体项目已确认的决定只适用于匹配的项目和语境，不能自动推广到其他模组。

## 文件

| 文件 | 用途 | 是否可直接用于翻译 |
|---|---|---|
| `项目进度.md` | 当前项目、最近进度、下一步、未决问题的小型交接摘要 | 仅作上下文提醒，不是译法依据 |
| `翻译记忆.jsonl` | 用户确认的最终源文与译文，用于复用译法、专名和句式 | 是，但须核对语境与保留字符串 |
| `已确认译法.jsonl` | 用户确认的术语补充或对基线译法的项目级纠偏 | 是，仅用于匹配的项目与语境 |
| `待确认译法.jsonl` | 候选术语、候选译法和待询问用户的问题 | 否 |

## 何时写入

1. 翻译时先按规范检索基线和已确认记忆，给出译文；未确认的候选只进 `待确认译法.jsonl`。
2. 用户明确确认、定稿或要求记录后，才把最终译文或术语写入对应的“已确认”JSONL。
3. 写入前先查重：同一项目、原文或术语和语境已有相同确认记录时，不重复追加。需要纠正旧记录时须经用户确认，追加新记录，并用可选字段 `supersedes` 指向被更正的记录编号；旧记录保留以便追溯，同一事项以较新的更正为准。
4. `待确认译法.jsonl` 中的条目解决后，从该文件移除，再写入确认文件。未解决的问题也应同步到 `项目进度.md` 的待定事项。
5. 新结论只写入本目录。除非用户明确要求，不修改 `术语本.json`、`汉化参考/` 或 `翻译规范.txt`。

## JSONL 格式

- 每行一个完整 JSON 对象，UTF-8 编码，不写注释、空行或尾逗号。
- 编号依次递增：翻译记忆用 `tm-000001`，术语用 `term-000001`，待确认用 `pending-000001`。
- `project` 填模组、作品或任务名；跨项目通用时填 `通用`。`context` 填该译法的使用范围，例如界面提示、事件正文、舰船名称、专名。
- `source` / `term` 保持原文大小写与符号；`target` / `translation` 是用户确认的最终简体中文。`note` 用于说明理由、限制或纠偏，不写演绎过程。
- 日期用 `YYYY-MM-DD`。未列出的字段是可选的；不要在无内容时编造来源或备注。

### `翻译记忆.jsonl`

必填：`id`、`status`（固定为 `confirmed`）、`project`、`source`、`target`、`context`、`confirmedAt`。  
可选：`sourceRef`（文件、键名或用户提供的出处）、`notes`、`supersedes`。

仅作格式示例（不是已记录数据）：

```json
{"id":"tm-000001","status":"confirmed","project":"示例模组","source":"Your example sentence.","target":"你的示例句子。","context":"界面提示","sourceRef":"example_l_simp_chinese.yml:example_key","confirmedAt":"2026-12-20","notes":"仅作格式示例"}
```

### `已确认译法.jsonl`

必填：`id`、`status`（固定为 `confirmed`）、`project`、`term`、`translation`、`variants`（字符串数组，可为空）、`caseSensitive`、`note`（可为空字符串）、`context`、`confirmedAt`。  
可选：`pos`、`refs`（参考文件或依据的字符串数组）、`supersedes`。

仅作格式示例（不是已记录数据）：

```json
{"id":"term-000001","status":"confirmed","project":"示例模组","term":"Example Engine","translation":"示例引擎","variants":["Example Drive"],"caseSensitive":false,"note":"仅作格式示例","context":"舰船部件名称","refs":["汉化参考/已有汉化/示例模组/example_l_simp_chinese.yml"],"confirmedAt":"2026-12-20"}
```

### `待确认译法.jsonl`

必填：`id`、`status`（固定为 `pending`）、`project`、`term`、`candidates`（候选字符串数组，可为空）、`context`、`question`、`createdAt`。  
可选：`sourceRef`、`notes`。

仅作格式示例（不是已记录数据）：

```json
{"id":"pending-000001","status":"pending","project":"示例模组","term":"Example Term","candidates":["候选译法一","候选译法二"],"context":"事件正文","question":"这里指示例势力，采用哪个译法？","createdAt":"2026-12-20"}
```
