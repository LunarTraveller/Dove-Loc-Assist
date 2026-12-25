# 分发、开源清理与双机同步指南

本文覆盖开源发布前的数据与历史审计结论、统一更新流程、常见故障排查以及“本人两台设备使用”的精简方案。

## 1. 开源发布前历史审计摘要（为何必须建干净新仓库）

原仓库的提交历史包含不应公开的内容，**仅在新提交中删除文件不会抹去历史对象**：

- 旧版静态本机令牌（v1 与 v2）：曾在多个历史提交及旧版 `dist/` 中出现（现已在 v2.1.0 代码与 `shared/config.json` 中移除，改为安装时随机生成）。
- 私有汉化资料与大块非代码资产：`汉化参考/`、`术语本.json`、`翻译规范.txt`、`翻译记忆/`、`dsh-plugin/有道-术语本/`、`插件改进任务书.docx`、以及 `dsh-plugin/有道-API路径/history/` 与 `批量文本测试/`（含 4 个已跟踪的 `.pyc` 与含绝对路径/流水号的任务 JSON）。
- 个人环境绝对路径与私有仓库引用：部分旧文档、历史快照及提交作者元数据中保留了本机路径与私有仓库地址。

### 推荐做法：用白名单导出建立干净的新开源仓库

**不要**把旧仓库直接转为公开。使用内置的导出与扫描命令生成零历史、零隐私的代码树：

```bash
# 1. 预览导出清单并执行严格隐私/密钥扫描（不写入磁盘）
node scripts/pta-cli.mjs export-public --dry-run

# 2. 导出到空目录并初始化干净 Git 仓库（无历史提交）
node scripts/pta-cli.mjs export-public --out "<clean-public-repo>" --init-git
```

导出范围（白名单）：

- 仓库根目录 `LICENSE`（`MITNC-1.0`）
- `chrome-plugin/paratranz-autofill-2.0/`（自动排除 `chrome-extension/src/config.local.js`、`验证记录.md`、`验证截图/`、`node_modules/`、`*.log`、`.tmp/`、`__pycache__/`、`*.pyc`、以及默认排除 `dist/`）

如需同时包含构建产物，请先在干净工作树重新构建 VSIX/ZIP 并附加 `--include-dist`；扫描器会解包检查压缩包内部，拒绝任何含旧静态令牌、`config.local.js` 或个人路径的产物。

> [!IMPORTANT]
> 导出完成并人工复核后，再由维护者在新仓库提交首个 commit、打版本标签（如 `v2.1.0`）、配置远端并推送；`pta-cli.mjs` 绝不会自动推送或改写现有仓库历史。

## 2. 统一更新流程（三端同步）

`git pull` 只更新源码，不会自动升级已安装的 VSIX 或已加载的 Chrome 扩展。推荐统一运行：

```bash
cd "<code-repo>/chrome-plugin/paratranz-autofill-2.0"
node scripts/pta-cli.mjs update
```

它依次完成：

1. 对代码仓与已配置的资料仓执行 `git pull --ff-only`。
2. **强制记录资料拉取结果**到 `local-config.json` 的 `dataSync` 字段（拉取失败时绝不静默伪装成最新，网关 `/health` 与 Chrome 面板会展示 `data_pull_failed` 告警）。
3. 同步 `chrome-extension/src/config.local.js`。
4. 调用 `build-vsix.py` 与 `scripts/build-chrome-zip.py` 重建产物并刷新 `dist/SHA256SUMS.txt`。
5. 如检测到 `code` CLI，自动安装新版 VSIX。
6. 运行 `doctor` 体检并打印需人工完成的重载步骤（VS Code 重载窗口、Chrome 重载扩展并刷新 ParaTranz 页、必要时重载/重启 DSH）。

三端通过 `X-PTA-Protocol: 2` 强制握手；若拉取后只更新了一端导致协议不匹配，网关/桥接将返回 HTTP `426 protocol_mismatch` 并在面板提示升级。

## 3. 常见运行问题与排查

- **移动仓库或重装 DSH 后网关失效**：运行 `node scripts/pta-cli.mjs link-gateway --repair`。切勿直接复制 `dsh-gateway/` 到 `node_modules`，`doctor` 与网关启动时均会告警 `copied_warning` / `gateway_install_not_linked`。
- **多开 VS Code 窗口**：第二个窗口检测到 `17654` 已被另一份同款桥接占用时，状态栏显示 **“共用其他窗口桥接”** 并安静待命；原主窗口关闭后自动尝试接管。若端口被无关程序占用，状态栏和弹窗会明确提示端口冲突，可在 `~/.paratranz-autofill-2.0/local-config.json` 或 VS Code 设置 `paratranzAutofill.bridgePort` 中调整。
- **DSH 网关端口冲突**：检查 `127.0.0.1:17655` 监听进程，或在 `local-config.json` / profile `cordis.patch.yml` 中修改端口（同时需同步 Chrome `manifest.json` 的 `host_permissions` 并重跑 `setup`）。
- **令牌不匹配 / 403 `unauthorized`**：运行 `node scripts/pta-cli.mjs setup` 重新同步 `config.local.js`，或在面板“连接配对 / 版本”重新粘贴 `node scripts/pta-cli.mjs pairing --json` 的输出。

## 4. 本人两台设备使用的精简方案

如果暂时只供本人在两台设备上使用，无需公开发布、多人权限管理或强制拆库：

1. **同步代码与标签**：确保主设备已提交并推送最新代码，按需打版本标签（如 `v2.1.0`），第二台设备 `git pull --ff-only`。
2. **第二台设备独立初始化**：在第二台设备运行一次 `node scripts/pta-cli.mjs setup`（若未拆库，直接 `--data-repo "<仓库根目录>"`），并分别完成 VSIX 安装、Chrome 扩展加载与 DSH 启用。
3. **本机状态各自保存**：两台设备各自拥有独立的 `local-config.json` 令牌、DSH 登录态、有道凭据、VS Code 译文根目录和 Chrome 主题/模型偏好，均不随仓库同步。
4. **保持单写入者节奏**：开工前先拉取，收工前提交推送；不要两台设备同时修改同一批译文或翻译记忆 JSONL。
5. **每次更新后重载三端**：使用 `node scripts/pta-cli.mjs update` 或手动重装 VSIX + 重载 Chrome 扩展 + 重载 DSH，并用 `doctor` 核对三端协议版本一致。
6. **若第二台为 macOS / Linux**：需补做一次真实端到端验证；API 与文档模式代码已跨平台，Windows 有道 APP 直读与混元（MT3）暂仅支持 Windows。
