# AI 与人工可执行接入清单（AI Onboarding）

本文面向协助用户配置环境的 AI 助手与人工操作者。**禁止写死任何设备盘符、用户名或固定安装目录**；路径均使用占位符 `<code-repo>`、`<data-repo>`、`<dsh-profile>`。

标注约定：

- `[CLI]`：可由 AI 或用户直接在终端执行。
- `[需人工操作]`：涉及浏览器开关、工作区信任、弹窗授权或凭据输入，AI 应停下来提示用户点击完成。

## 0. 前置要求

- DSH 版本：`^0.3.0-rc.4`（强制要求）
- VS Code：`^1.80.0`
- Chrome 或 Chromium 浏览器
- Node.js（系统 `node` 或 DSH 内置运行时 Node）与 Python 3（仅打包 VSIX/ZIP 需要）
- 克隆好的代码仓库 `<code-repo>` 与资料仓库 `<data-repo>`（外部用户可复制 `<code-repo>/chrome-plugin/paratranz-autofill-2.0/examples/minimal-data-repo` 作为初始资料目录）

## 1. 初始化本机配置与令牌 `[CLI]`

```bash
cd "<code-repo>/chrome-plugin/paratranz-autofill-2.0"
node scripts/pta-cli.mjs setup --data-repo "<data-repo>"
```

- 如需指定非默认 DSH profile，追加 `--dsh-profile "<dsh-profile>"`。
- 如需启用 Windows 本机混元（MT3），追加 `--hunyuan-dir "<hunyuan-dir>"`。
- 如需轮换现有本机令牌，追加 `--rotate-tokens`。
- **成功标志**：
  - 输出已创建/复用 `~/.paratranz-autofill-2.0/local-config.json`（POSIX 权限 `0600`）。
  - 输出已生成 `chrome-extension/src/config.local.js`（gitignored）。
  - 输出 DSH 网关已以 `link:` 方式写入 `<dsh-profile>/package.json` 与 `cordis.patch.yml`，并创建符号链接/目录联接。
- **失败排查位置**：
  - 若提示 `profile 目录不存在`，确认 DSH 至少启动过一次或显式传入 `--dsh-profile`。
  - 若提示 `普通复制目录`，说明曾复制安装而非链接，按提示手动移除该复制目录后再跑 `node scripts/pta-cli.mjs link-gateway --repair`。
  - 若提示 `未在 PATH 中找到 VS Code CLI (code)`，请手动执行下一步的 VSIX 安装或在 VS Code 命令面板选择“Install from VSIX...”。

## 2. 启用 DSH 网关 `[需人工操作]`

1. 打开或重启 DSH，确认插件 `@local/paratranz-autofill-gateway`（显示名 **ParaTranz自动装弹机**）已启用。
2. 如 DSH 弹出安装/信任/重载确认，请人工允许。
3. **成功标志**：`node scripts/pta-cli.mjs doctor` 中 `DSH 网关探测` 返回 `HTTP 200`，且 `dataStatus` 为 `ready`。
4. **失败排查位置**：
   - DSH 开发者日志/控制台搜索 `[ParaTranz-autofill-2.0]`。
   - 检查 `<dsh-profile>/cordis.patch.yml` 中 `workspaceRoot` 是否指向存在 `翻译规范.txt` 的目录。
   - 检查 `127.0.0.1:17655` 是否被其他进程占用。

## 3. 安装并信任 VS Code 桥接 `[CLI + 需人工操作]`

1. `[CLI]` 若 `setup` 未自动安装，运行：

   ```bash
   code --install-extension "<code-repo>/chrome-plugin/paratranz-autofill-2.0/dist/paratranz-autofill-bridge-2.1.0.vsix" --force
   ```

2. `[需人工操作]` 在 VS Code 执行 **Developer: Reload Window**。
3. `[需人工操作]` 如打开的译文工作区未受信任，在 VS Code 弹窗或状态栏中点击授予信任。
4. `[需人工操作]` 点击右下角状态栏“尚未选择译文目录”（或在 Chrome 文档模式打开图形目录选择器）选定包含 `_simp_chinese.yml` 的译文根目录。
5. **成功标志**：状态栏显示 **“ParaTranz自动装弹机：桥接就绪”**（多开窗口时从窗口显示“共用其他窗口桥接”）。
6. **失败排查位置**：运行命令 **ParaTranz自动装弹机 2.0：显示桥接日志**，检查 `127.0.0.1:17654` 监听与冲突提示。

## 4. 加载 Chrome 扩展 `[需人工操作]`

1. 打开 `chrome://extensions`。
2. 右上角开启 **“开发者模式”**。
3. 如曾安装旧版 1.0 扩展，先关闭或移除，避免页面出现两个面板。
4. 点击 **“加载已解压的扩展程序”**，选择 `<code-repo>/chrome-plugin/paratranz-autofill-2.0/chrome-extension`。
5. 若未使用 `config.local.js`（例如直接加载 zip 解压包），执行 `node scripts/pta-cli.mjs pairing --json`（或在 VS Code 运行“复制本机配对配置”），在面板的 **“连接配对 / 版本”** 中粘贴保存。
6. **成功标志**：扩展 ID 为 `glbnhgjiiobfbgahpcfenalidjlcaafe`，版本为 `2.1.0`。
7. **刷新页面 `[需人工操作]`**：切回或刷新已打开的 ParaTranz 词条标签页，右下角出现“ParaTranz自动装弹机”面板。
8. **失败排查位置**：`chrome://extensions` 中查看“错误”按钮，或按 F12 在 Console 检查 `token_not_configured`、`protocol_mismatch`、`unauthorized` 提示。

## 5. 首次填写有道凭据（仅 API 模式）`[需人工操作]`

1. 在 ParaTranz 页面选择 **API 模式**。
2. 若尚未配置有道智云 `appKey`/`appSecret`，面板会出现黄色提示与 **“填写有道凭据”** 链接。
3. 点击链接打开本机专用 `/settings` 页面，填写并保存（直接写入 DSH 凭据库 `youdao-draft/default`，不会生成工作区明文文件）。
4. **成功标志**：回到 ParaTranz 页面后不再提示缺凭据，自动重试或下一词条可正常进入 `youdao_draft → dsh_proofreading → completed`。

## 6. 最终一键体检 `[CLI]`

```bash
node scripts/pta-cli.mjs doctor
```

**成功标志**：无 `[ERR]` 项；`shared/config.json` 空令牌、`local-config.json` 权限、`config.local.js` 一致性、`dataRepo` 版本、`dshGatewayLink: linked`、以及 `17654`/`17655` 探测均为 `HTTP 200`。
