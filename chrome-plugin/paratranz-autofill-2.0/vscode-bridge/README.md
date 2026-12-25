# ParaTranz自动装弹机 2.0 · VS Code 桥接（v2.1.0 / Protocol v2）

这是 ParaTranz-autofill-2.0 的本地文件侧：

- 在 `127.0.0.1:17654`（默认端口，可通过本机运行时配置或 `paratranzAutofill.bridgePort` 调整）提供需要令牌鉴权与协议握手（`X-PTA-Protocol: 2`）的本机桥接。
- 令牌不再写入仓库或 VSIX 包。启动时自动读取或原子创建本机配置文件 `~/.paratranz-autofill-2.0/local-config.json`（POSIX 权限目录 `0700` / 文件 `0600`），也支持环境变量 `PTA_LOCAL_CONFIG` 与 `PTA_VSCODE_TOKEN` 覆盖。
- 多窗口自动备援：同时打开多个 VS Code 窗口时，后续窗口遇到 `EADDRINUSE` 会探测 `GET /health`。若确认是另一窗口的本桥接服务，则静默进入备援模式（状态栏显示“共用其他窗口桥接”），并在主窗口退出后自动接管；若端口被其他程序占用，状态栏会明确显示“端口冲突”并提示修改端口。
- 用户可在 VS Code 中使用原生文件夹选择框；Chrome 面板的“选择译文目录”使用 Chrome 内图形选择器，经本机桥接逐层读取文件夹列表，用户在浏览器内确认根目录。
- 读取网页文件路径的最后一段，把 `前缀_english.yml` 映射为 `前缀_simp_chinese.yml`，在根目录内递归查找。多个同名候选按网页相对路径后缀消歧，仍不唯一就报错，不擅自选择。macOS（APFS）和 Windows 上按大小写不敏感匹配文件名与目录后缀。
- 打开目标文件后直接读取该文档的实时缓冲区（包括未保存修改），按“键名”返回引号内原文；不写、不保存任何本地文件。
- 未受信任的工作区返回 `workspace_untrusted`。由用户在 VS Code 中授予信任，扩展不绕过该限制。

## 命令

在 VS Code 命令面板运行：

- **ParaTranz自动装弹机 2.0：选择译文根目录**
- **ParaTranz自动装弹机 2.0：清除译文根目录**
- **ParaTranz自动装弹机 2.0：显示桥接日志**
- **ParaTranz自动装弹机：复制本机配对配置**（将本机 `vscodeBridge` / `dshGateway` 配对 JSON 复制到剪贴板，供 Chrome 面板导入）

## 设置

- `paratranzAutofill.translationRoot`（machine 级）：译文根目录绝对路径。
- `paratranzAutofill.bridgePort`（machine 级，默认 `0`）：可选的监听端口；`0` 表示沿用本机运行时配置或默认 `17654`。修改后重载窗口生效。

## 状态栏行为

右下角状态栏按以下优先级显示与响应点击：

1. **端口冲突 / 桥接异常**：点击打开日志（不会被“未受信任”或“未选择目录”覆盖）。
2. **共用其他窗口桥接**（备援模式）：点击打开日志。
3. **工作区未受信任 / 尚未选择译文目录**：点击直接进入原生文件夹选择框（未受信任时提示管理信任）。
4. **桥接就绪**：点击打开日志。

## 本地接口

除 `OPTIONS` 预检外，所有请求头必须带 `X-PTA-Token`（恒定时间校验）；若携带 `X-PTA-Protocol` 且版本超出 `minProtocolVersion..protocolVersion`（当前为 `2`），返回 HTTP `426 protocol_mismatch`。响应均带 `X-PTA-Protocol` 与 `X-PTA-Version`。

- `GET /health`（返回 `protocolVersion`、`minProtocolVersion`、`instanceRole`、`workspaceTrusted`、`rootConfigured`、`rootName`）
- `POST /v1/resolve-entry`，JSON：`{ "webFilePath": "...", "key": "..." }`
- `POST /v1/root/select`，打开 VS Code 的文件夹选择框
- `POST /v1/fs/list`，JSON：`{ "path": "" }` 取快捷位置／磁盘（非 Windows 返回 `/`）；传目录绝对路径返回子文件夹和上级路径（只返回目录，不返回文件内容）
- `POST /v1/root/set`，JSON：`{ "path": "..." }` 校验该目录可读且至少包含一个 `.yml/.yaml` 本地化文件后保存为译文根目录

错误为 `{ "ok": false, "error": "错误码", "message": "说明", "details": ... }`。
