# 独立资料仓库规范（Data Repo Spec）

本规范定义 ParaTranz-autofill-2.0（v2.1.0+）在代码与资料拆分后的目录契约、版本校验、访问边界与离线兜底策略。

## 1. 固定目录结构

```text
<data-repo>/
├─ data-manifest.json            # 推荐：资料版本与兼容性清单
├─ 翻译规范.txt                   # 必需：校对权威规则，缺失时网关拒绝校对
├─ 术语本.json                    # 可选（推荐）：通用基础术语 JSON 数组
├─ 翻译记忆/
│  ├─ README.md                  # 推荐：JSONL 字段说明
│  ├─ 已确认译法.jsonl            # 可选：项目级已确认术语纠偏
│  ├─ 翻译记忆.jsonl              # 可选：已确认最终源文-译文对
│  ├─ 待确认译法.jsonl            # 可选：候选问题（网关不作为权威依据）
│  └─ 项目进度.md                 # 可选：人工交接摘要（网关不读取）
└─ 汉化参考/
   ├─ 已有汉化/                   # 可选：高优先级参考 YML 目录
   └─ 原版汉化/                   # 可选：基线参考 YML 目录
```

## 2. 资料文件归属约定

| 资料 | 归属 | 网关是否读取 | 说明 |
| --- | --- | --- | --- |
| `翻译规范.txt` | 资料仓库 | 是（必需） | 缺失时 `dataStatus = "missing_rules"`，校对报错 `data_rules_missing` |
| `术语本.json` | 资料仓库 | 是（可选） | 缺失时产生非阻断告警 `glossary_missing` |
| `翻译记忆/*.jsonl` | 资料仓库 | 是（可选） | 仅读取 `已确认译法.jsonl` 与 `翻译记忆.jsonl`，支持文件变更热刷新 |
| `汉化参考/` | 资料仓库 | 是（可选） | 按同文件名同键按需检索，不整库注入提示词 |
| `项目进度.md` | 资料仓库 | 否 | 仅供人工/代理跨会话交接，更新流程随资料仓统一维护 |
| 有道术语本模板/表格（如 `术语本.xlsx`） | 资料仓库（辅助区） | 否 | 仅在有道控制台导入词库时使用，不属于代码仓开源范围 |

## 3. `data-manifest.json` 版本契约

```json
{
  "schemaVersion": 1,
  "dataVersion": "1.0.0",
  "updatedAt": "2026-12-25",
  "minProgramVersion": "2.0.0",
  "description": "团队统一汉化规范、术语与翻译记忆"
}
```

- **打标签规则**：维护者每次发布稳定资料更新时，递增 `dataVersion`（SemVer），同步更新 `updatedAt`（`YYYY-MM-DD`），并打 Git 标签（如 `data-v1.0.0`）。
- **程序 ↔ 资料兼容性**：代码仓 `shared/config.json` 维护 `minDataVersion`（当前 `1.0.0`）。
  - 资料版本低于 `minDataVersion` → 网关 `dataStatus = "version_too_old"`，校对返回阻断错误 `data_version_too_old`。
  - 缺少 `data-manifest.json` → 非阻断告警 `data_manifest_missing`。
  - `updatedAt` 超过 30 天（可由网关 `pluginConfig.staleDataDays` 覆盖）→ 非阻断告警 `data_stale`。
  - `local-config.json` 记录 `dataSync.lastPullStatus === "failed"` → 非阻断告警 `data_pull_failed`，前端醒目提示当前资料可能不是最新。
- **网关定位资料优先级**：`pluginConfig.workspaceRoot`（profile `cordis.patch.yml`）→ 环境变量 `PTA_DATA_REPO` → `local-config.json` 的 `dataRepoPath` → 旧版向上查找 `翻译规范.txt` + `翻译记忆/`。
- **严禁将本机绝对路径提交进公开代码仓库**。

## 4. 最小示例与外部开源可用性

若代码仓库公开而团队资料仓库保持私有，外部使用者无法直接获得团队私有资料。仓库随附零隐私的最小可运行模板：

- 路径：`chrome-plugin/paratranz-autofill-2.0/examples/minimal-data-repo/`
- 包含：有效 `data-manifest.json`、最小通用 `翻译规范.txt`、2 条示例 `术语本.json`、空 `翻译记忆/*.jsonl` 与 `汉化参考/` 占位目录。
- 外部用户可直接复制该模板作为自己的资料仓库目录，完成 `setup --data-repo` 后即可跑通 `/health` 与校对链路。

## 5. 访问权限、分支保护与维护方式

- **推荐策略**：资料仓库设为**组内私有**（仅维护者拥有直接写入权限，其余成员设为 `Read` 只读）。
- **分支保护**：开启默认分支保护，禁止强推与删除，要求通过 PR（合并请求）由维护者审定后合并；术语与规范变更必须经过人工核对。
- **热更新**：网关按关键文件 mtime/size 指纹自动失效缓存，成员拉取资料仓库更新后通常无需重启 DSH 即可生效。

## 6. GitHub 不可达时的离线兜底

当成员网络暂时无法访问 GitHub 时：

1. 维护者打包发布某个标签的资料归档（如 `data-v1.0.0.zip` + SHA-256 校验值）通过内网/网盘分发。
2. 成员解压到本机独立目录，并在 `setup --data-repo <解压目录>` 或 `cordis.patch.yml` 中指向该目录。
3. 此时 `pta-cli.mjs update` 会诚实记录 `dataSync.lastPullStatus = "failed"`（非 Git 目录），不会假装已是最新版本；网络恢复后改回 Git 克隆目录执行 `update` 即可。
