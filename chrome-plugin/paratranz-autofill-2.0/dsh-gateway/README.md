# ParaTranz-autofill-2.0 · DSH 校对网关

DSH 插件包 `@local/paratranz-autofill-gateway`（v2.1.0，协议版本 `2`），通过本机回环接口统一提供有道初译、有道翻译软件取稿、本机混元（MT3）初译、DSH 校对和凭据设置。只接受带 `X-PTA-Token` 的本机请求；令牌不再硬编码进 Git，而是从本机运行时配置或环境变量读取。

## 接口

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/health`、`/v1/status` | 版本、协议版本、DSH 引擎要求、安装模式（`linked` / `copied_warning`）、资料目录状态/版本/文件清单/告警、凭据是否已配置、默认校对模型与思考强度、`hunyuanModeAvailable` 与混元运行状态、平台标识；不返回凭据 |
| POST | `/v1/jobs` | 创建异步任务：`{source,key,filePath,project,skipProofread,provider,proofreadTarget}`；`provider` 可省略或为 `api`，有道翻译软件为 `app`，混元为 `hunyuan`；`proofreadTarget` 可选，为 `{provider,model,reasoningEffort?}`，缺省使用网关默认的 DeepSeek-V4.1-Flash low |
| POST | `/v1/hunyuan/start` | 用户确认小模型模式后显式启动或复用模型（仅 Windows 支持 PowerShell 启动脚本；非 Windows 返回 `platform_not_supported`） |
| POST | `/v1/hunyuan/stop` | 用户确认切换/刷新清理后停止本工作区的 `llama-server`，等待端口不再响应并返回 `stopped`；若无法确认，返回 `hunyuan_stop_failed` |
| GET | `/v1/proofread-options` | 返回当前 DSH DeepSeek Account 目录中可选的校对模型、显示名、各模型支持的思考强度以及网关默认目标 |
| GET | `/v1/jobs/:id` | 查询阶段和候选译文；失败时只返回错误，不返回有道初稿 |
| POST | `/v1/jobs/:id/cancel` | 取消任务；Chrome 在切换词条／模式或关闭开关时调用 |
| GET | `/settings` | 有道凭据专用设置页（页面内令牌由 URL 片段提供，不发送到服务器日志） |
| GET | `/api/credentials/status` | 是否已配置凭据 |
| POST | `/api/credentials` | `{appKey,appSecret}`，直接写入 DSH 的 `youdao-draft/default` |

任务阶段：`queued` → `youdao_draft`（或混元的 `hunyuan_draft`）→ `dsh_proofreading` → `validating` → `completed`；失败为 `failed`，取消为 `cancelled`。

### 协议握手与鉴权

- 令牌校验使用常量时间比较（SHA-256 + `crypto.timingSafeEqual`）。
- 响应头统一返回 `X-PTA-Protocol: 2`、`X-PTA-Version: 2.1.0` 与 `Access-Control-Expose-Headers: X-PTA-Protocol, X-PTA-Version`。
- 若请求携带 `X-PTA-Protocol` 且不在 `[minProtocolVersion, protocolVersion]` 范围内，返回 HTTP `426`（`error: "protocol_mismatch"`）；未携带该头的 CLI/测试请求保持向后兼容。

## 资料仓库与降级启动

资料路径按以下优先级解析（绝对路径不写入公共仓库）：

1. DSH 插件配置 `pluginConfig.workspaceRoot`
2. 环境变量 `PTA_DATA_REPO`
3. 本机配置 `~/.paratranz-autofill-2.0/local-config.json` 的 `dataRepoPath`
4. 兼容旧布局：从 `dsh-gateway/` 向上查找同时包含 `翻译规范.txt` 与 `翻译记忆/` 的目录

若资料目录未配置、路径无效、缺少 `翻译规范.txt` 或 `data-manifest.json` 版本低于 `minDataVersion`：

- **网关仍会以诊断模式启动**，`/health`、`/v1/status`、`/settings` 正常响应，并在 `dataStatus` / `dataFiles` / `dataWarnings` 中报告具体原因。
- 需要校对的任务会在调用初译或校对模型前直接失败，返回结构化错误码：`data_not_configured`、`data_path_invalid`、`data_rules_missing`、`data_version_too_old`。
- 非阻塞告警（写入 `/health` 与校对响应的 `dataWarnings`）：`data_manifest_missing`、`data_pull_failed`、`data_stale`、`glossary_missing`。
- 规范、术语本、记忆文件、清单与参考目录会基于文件 `mtime/size` 指纹自动热重载；拉取资料仓库后无需重启 DSH 即可生效。

可直接使用 `../examples/minimal-data-repo` 作为最小示例资料目录进行全新环境联调。

## 混元（MT3）小模型模式

- `provider: "hunyuan"` 默认使用 `127.0.0.1:8080`、模型别名 `Hy-MT3-Q5`。
- 混元目录按以下优先级解析：`pluginConfig.hunyuanDir` > `PTA_HUNYUAN_DIR` > `local-config.json` 的 `hunyuanDir` > 资料根目录同级且确实存在的 `混元/`。与资料仓库解耦，缺失时 `hunyuanModeAvailable` 为 `false`。
- 混元启动/停止脚本为 Windows PowerShell 脚本；在 macOS/Linux 上 `hunyuan.available` 返回 `false` 并附带 `unavailableReason: "platform_not_supported"`，不会尝试调用 `powershell.exe`。
- 混元只负责初译，**必须经过 DSH 校对**；`provider:"hunyuan"` 与 `skipProofread:true` 同时出现时在创建任务前拒绝。失败或校验不通过时不填入、不退回未校对初稿。
- 每次初译按当前词条即时准备精简规范卡、已确认术语、安全基础术语和少量相近无标记人工译文，使用 `[[ZH_A]]` 系列占位符遮蔽/还原，最多重试 2 次。

## 有道翻译软件（APP 模式）

`provider: "app"` 经 `youdao-app.js` 连接本机 CEF 调试接口（默认 `http://127.0.0.1:65123/json/list`，可由 `pluginConfig.youdaoAppCdpUrl` 覆盖），不读取 `youdao-draft/default` 凭据。APP 请求在网关内串行使用唯一原文框；失败或超时绝不返回旧译文。现阶段依赖有道翻译 Windows 11.3.16.0 的 CEF 页面结构。

## 本机配置与安装模式

- 静态默认值见 `defaults.json` 与仓库的 `../shared/config.json`（均不含令牌）。
- 机器本机配置路径：`PTA_LOCAL_CONFIG` 或 `~/.paratranz-autofill-2.0/local-config.json`（POSIX 权限 `0o700` 目录 / `0o600` 文件）。首次启动或执行 `pta-cli setup` 时以原子 `wx` 方式生成两个不同的 48 位十六进制令牌；并发启动遇到 `EEXIST` 时重新读取以收敛到同一份令牌。
- 插件 `apply(ctx, config)` 可选覆盖：`host`、`port`、`token`、`extensionOrigin`、`workspaceRoot`、`hunyuanDir`、`hunyuanHost`、`hunyuanPort`、`hunyuanLogFile`、`youdaoAppCdpUrl`、`staleDataDays`。
- 若相邻 `../shared/config.json` 不存在，网关判定 `installMode: "copied_warning"` 并在 `installWarnings` 中包含 `"gateway_install_not_linked"`，仍基于 `defaults.json` + 本机配置继续启动，提示用户用 `pta-cli link-gateway` 修复目录链接。
- 若绑定端口时遇到 `EADDRINUSE`，网关会探测 `/health` 以区分“已有另一个 DSH 网关实例在运行”和“端口被其他程序占用”。

凭据只保存在 DSH 凭据库；错误、任务响应及本文件均不包含密钥。`/settings` 只在本机回环提供，不对外开放。
