# ParaTranz-autofill-2.0 · DSH 校对网关

DSH 插件包 `@local/paratranz-autofill-gateway`，通过本机回环接口统一提供有道初译、可选 DSH 校对和凭据设置。只接受带 `X-PTA-Token` 的本机请求，令牌和端口见仓库的 `shared/config.json`。

## 接口

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/health`、`/v1/status` | 版本、凭据是否已配置、默认校对模型；不返回凭据 |
| POST | `/v1/jobs` | 创建异步任务：`{source,key,filePath,project,skipProofread}` |
| GET | `/v1/jobs/:id` | 查询阶段和候选译文；失败时只返回错误，不返回有道初稿 |
| POST | `/v1/jobs/:id/cancel` | 取消任务；Chrome 在切换词条／模式或关闭开关时调用 |
| GET | `/settings` | 有道凭据专用设置页（页面内令牌由 URL 片段提供，不发送到服务器日志） |
| GET | `/api/credentials/status` | 是否已配置凭据 |
| POST | `/api/credentials` | `{appKey,appSecret}`，直接写入 DSH 的 `youdao-draft/default` |

任务阶段：`queued` → `youdao_draft` → `dsh_proofreading` → `validating` → `completed`；失败为 `failed`，取消为 `cancelled`。

## 校对边界

- 默认必须经过 DSH 校对；模型失败、返回非约定 JSON、保护片段校验失败都不会把有道初稿冒充校稿填入。
- `skipProofread=true` 才允许只返回有道初稿；结果固定 `proofread:false`、`unverified:true`、`autoSaveSafe:false`，并附带未校对警告。
- `autoSaveSafe` 只在经过校对、模型没有标为不确定、且没有警告时为 `true`；它只表示允许 Chrome 考虑自动保存，不表示语义绝对正确。
- 调用 `ctx.llm.stream` 使用 DSH 当前默认模型，不向模型提供工具。校对器返回 `{translation,warnings,uncertain}`，以后其他模型可替换同一校对器接口。
- 只读取与当前词条相关的参考资料；不整库发送，也不写入已确认翻译记忆。

## 配置与数据

默认端口、回环地址、本地令牌及 Chrome 扩展来源取自 `../shared/config.json`。插件 `apply(ctx, config)` 可选覆盖 `host`、`port`、`workspaceRoot`。工作区根目录由包含 `翻译规范.txt` 和 `翻译记忆/` 的最近祖先自动定位。

凭据只保存在 DSH 凭据库；错误、任务响应及本文件均不包含密钥。`/settings` 只在本机回环提供，不对外开放。
