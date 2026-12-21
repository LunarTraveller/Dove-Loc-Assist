# ParaTranz-autofill-2.0 · DSH 校对网关

DSH 插件包 `@local/paratranz-autofill-gateway`，通过本机回环接口统一提供有道初译、有道翻译软件取稿、本机混元（MT3）初译、DSH 校对和凭据设置。只接受带 `X-PTA-Token` 的本机请求，令牌和端口见仓库的 `shared/config.json`。

## 接口

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/health`、`/v1/status` | 版本、凭据是否已配置、默认校对模型与思考强度、`hunyuanModeAvailable` 与混元服务运行状态；不返回凭据 |
| POST | `/v1/jobs` | 创建异步任务：`{source,key,filePath,project,skipProofread,provider,proofreadTarget}`；`provider` 可省略或为 `api`，有道翻译软件为 `app`，混元为 `hunyuan`；`proofreadTarget` 可选，为 `{provider,model,reasoningEffort?}`，缺省使用网关默认的 DeepSeek-V4.1-Flash low |
| POST | `/v1/hunyuan/start` | 用户确认小模型模式后显式启动或复用模型：已有健康的 `Hy-MT3-Q5` 时直接返回；未运行时调用工作区启动脚本并等待就绪。健康检查不会触发此路由 |
| POST | `/v1/hunyuan/stop` | 用户确认切换/刷新清理后停止本工作区的 `llama-server`，等待端口不再响应并返回 `stopped`；若无法确认，返回 `hunyuan_stop_failed`，不谎报显存已释放 |
| GET | `/v1/proofread-options` | 返回当前 DSH DeepSeek Account 目录中可选的校对模型、显示名、各模型支持的思考强度以及网关默认目标 |
| GET | `/v1/jobs/:id` | 查询阶段和候选译文；失败时只返回错误，不返回有道初稿 |
| POST | `/v1/jobs/:id/cancel` | 取消任务；Chrome 在切换词条／模式或关闭开关时调用 |
| GET | `/settings` | 有道凭据专用设置页（页面内令牌由 URL 片段提供，不发送到服务器日志） |
| GET | `/api/credentials/status` | 是否已配置凭据 |
| POST | `/api/credentials` | `{appKey,appSecret}`，直接写入 DSH 的 `youdao-draft/default` |

任务阶段：`queued` → `youdao_draft`（或混元的 `hunyuan_draft`）→ `dsh_proofreading` → `validating` → `completed`；失败为 `failed`，取消为 `cancelled`。

## 混元（MT3）小模型模式

- `provider: "hunyuan"` 的初稿来自工作区同级的 `混元/`，默认地址 `127.0.0.1:8080`、模型别名 `Hy-MT3-Q5`。启动脚本、停止脚本、运行时或模型文件缺失时返回 `hunyuan_unavailable`；端口被其他服务占用时返回 `hunyuan_port_conflict`，不启动重复实例，也不停止未知进程。
- 模型生命周期由 DSH 网关管理，Chrome 不连接 `8080`。只有用户确认后的 `/v1/hunyuan/start` 会加载模型；明确切换模式或页面刷新清理时调用 `/v1/hunyuan/stop`。模型就绪后保留加载以加快后续词条。网关热卸载时，只清理由它启动的实例。
- 混元只负责初译，**必须经过 DSH 校对**；`provider:"hunyuan"` 与 `skipProofread:true` 同时出现时在创建任务前拒绝。混元失败、结构重试耗尽、DSH 失败或最终校验失败都不填入，也不退回未校对初稿。
- 每次初译由 DSH 网关按当前工作区和词条即时准备提示包：当前规范的精简执行卡、匹配本项目/语境的已确认术语、筛选后的安全基础术语、少量相近人工译文，以及遮蔽后的原文。没有额外调用一个 DSH 模型来编写提示词。
- 为混元选例子时只取同项目的无标记相近记忆并排除与当前原文完全相同的条目；不把当前词条的参考译文或同键人工译文交给初稿模型。基础术语只作可选提示，含歧义或语境限制的条目不自动注入。
- 保护片段沿用测试过的 `[[ZH_A]]` 系列遮蔽/还原方式；参数为 `temperature 0.7`、`top_p 1.0`、`top_k -1`、`max_tokens 4096`、起始种子 `20261220`。只有请求失败、非正常结束、混入思考内容或保护结构不合格才最多重试两次，并使用递增种子；结构合格的初稿仍交给 DSH 核对专名、术语、数字和指代关系。
- 混元初稿由 DSH 校对器接收为通用 `machine_draft`（带 `draft_provider`、`draft_warnings`），默认校对模型仍为 DeepSeek-V4.1-Flash / low，用户已选的校对模型和思考强度继续生效。校对输出经独立 `validateCandidate` 最终校验后才返回。

`provider: "app"` 的 `youdao_draft` 阶段改由 `youdao-app.js` 经有道翻译软件本机调试接口完成，不读取 `youdao-draft/default` 凭据。默认入口为 `http://127.0.0.1:65123/json/list`，可由 DSH 插件配置 `youdaoAppCdpUrl` 覆盖。读取时使用主窗口页面中的 `#js_fanyi_input`、`#js_fanyi_output_resultOutput` 和 Vue 的本次 `requestId`／`sseLoading` 等状态，要求新请求编号、非空译文、加载态结束并连续稳定；失败或超时不返回旧译文。

APP 请求在网关内串行使用唯一原文框，DSH 校对在释放该锁之后执行，仍可与 API 任务并行。网页填入后不主动清空原文框，软件中的原文和译文保持原样；Chrome 不再调用填入后的清空接口。下一个词条提交 APP 任务时，网关取得原文框锁后先清空它并确认清空，再写入新的原文；如果旧原文框无法清空，本轮失败且不会写入新原文。

## 校对边界

- 默认必须经过 DSH 校对；模型失败、返回非约定 JSON、保护片段校验失败都不会把机器初稿冒充校稿填入。小模型模式不能跳到未校对路径。
- `skipProofread=true` 才允许只返回有道初稿；结果固定 `proofread:false`、`unverified:true`、`autoSaveSafe:false`，并附带未校对警告。
- `autoSaveSafe` 只在经过校对、模型没有标为不确定、且没有警告时为 `true`；它只表示允许 Chrome 考虑自动保存，不表示语义绝对正确。
- 调用 `ctx.llm.stream` 时默认使用 `provider: "deepseek-account"`、`model: "deepseek-flash"`（DSH 显示名 **DeepSeek-V4.1-Flash**）、`reasoningEffort: "low"`，不跟随 DSH 的交互默认模型；Chrome 可通过 `POST /v1/jobs` 的 `proofreadTarget` 按任务指定其他模型或该模型支持的强度。网关按 DSH 当前模型目录验证选择，非法模型或强度在调用模型前拒绝；不向模型提供工具。校对器返回 `{translation,warnings,uncertain}`，以后其他模型可替换同一校对器接口。
- 只读取与当前词条相关的参考资料；不整库发送，也不写入已确认翻译记忆。

## 配置与数据

默认端口、回环地址、本地令牌及 Chrome 扩展来源取自 `../shared/config.json`。插件 `apply(ctx, config)` 可选覆盖 `host`、`port`、`workspaceRoot`，以及 `hunyuanDir`、`hunyuanHost`、`hunyuanPort`、`hunyuanLogFile`。工作区根目录由包含 `翻译规范.txt` 和 `翻译记忆/` 的最近祖先自动定位；默认混元目录是工作区根目录同级的 `混元/`。

现阶段的 APP 读取依赖有道翻译 11.3.16.0 的 CEF 页面结构；软件升级后若端口、主窗口标题或 DOM／Vue 状态变化，会以 `youdao_app_*` 错误失败并保留网页原文，不填入旧译文。仅连接 `127.0.0.1`，不要把该调试端口暴露到网络。

凭据只保存在 DSH 凭据库；错误、任务响应及本文件均不包含密钥。`/settings` 只在本机回环提供，不对外开放。
