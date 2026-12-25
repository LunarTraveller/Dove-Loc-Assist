# ParaTranz-autofill-2.0（ParaTranz自动装弹机）

界面显示名：**ParaTranz自动装弹机**。工程名、包名、扩展 ID 和回环接口保持 `ParaTranz-autofill-2.0` 不变。当前版本：**`2.1.0`（协议 `v2`）**。

本目录包含三个协同组件与一套统一运维 CLI：

- **Chrome 扩展**（`chrome-extension/`）：右下角 Shadow DOM 面板，支持 API／APP／文档／小模型四模式、图形目录选择器、浅色／深色主题切换、校对模型与思考强度选择、以及“连接配对 / 版本”诊断面板。
- **VS Code 桥接**（`vscode-bridge/`）：监听 `127.0.0.1:17654`，按 `_english.yml` → `_simp_chinese.yml` 映射查找并打开本地译文，读取实时缓冲区（不写文件），支持多窗口待命接管。
- **DSH 校对网关**（`dsh-gateway/`）：插件包 `@local/paratranz-autofill-gateway`，监听 `127.0.0.1:17655`，统一提供有道 API 初译、有道桌面软件 APP 取稿、本机混元（MT3）初译、DSH 模型校对与 `/settings` 凭据设置页。
- **统一运维 CLI**（`scripts/pta-cli.mjs`）：零依赖跨平台脚本，覆盖本机配置初始化与令牌生成、DSH 网关链接注册/修复、统一更新、健康诊断、配对导出和开源白名单导出扫描。

## 运行要求

- **DSH 版本（书面强制要求）**：`^0.3.0-rc.4`（写入 `shared/config.json` 与 `dsh-gateway/package.json`，不再维护旧版本兼容分支）。
- **VS Code**：`^1.80.0`。
- **Node.js**：用于运行测试与 `scripts/pta-cli.mjs`（可使用系统 Node，或 DSH 自带运行时 Node）。
- **Python 3**：仅用于运行 `build-vsix.py` 和 `scripts/build-chrome-zip.py` 构建安装包。
- **Chrome / Chromium**：加载 `chrome-extension/` 未打包扩展（固定公钥确保扩展 ID 恒为 `glbnhgjiiobfbgahpcfenalidjlcaafe`）。

## 跨平台能力矩阵

| 能力 | Windows | macOS / Linux | 说明 |
| --- | --- | --- | --- |
| 文档模式（VS Code 桥接） | 已支持 | 代码已适配 | 需在新平台完成一次端到端实测 |
| API 模式（有道智云 + DSH） | 已支持 | 跨平台 | 依赖 DSH 中已配置 `youdao-draft/default` |
| APP 模式（有道桌面软件） | 已支持（11.3.16.0） | 暂未验证 | 依赖 Windows 桌面客户端本机调试入口 `127.0.0.1:65123` |
| 小模型模式（本机混元 MT3） | 已支持（独立部署 `混元/`） | 不支持 | 网关在非 Windows 平台优雅报告不可用 |
| `pta-cli.mjs` 初始化/链接/更新/诊断 | 支持 | 支持 | 零依赖 Node ESM |

## 架构与配置（无仓库静态令牌）

仓库内 `shared/config.json` 与 `chrome-extension/src/config.js` **不包含静态令牌**，令牌在每台设备初始化时随机生成：

- **本机运行时配置**：`~/.paratranz-autofill-2.0/local-config.json`（POSIX 权限 `0700`/`0600`，可用环境变量 `PTA_LOCAL_CONFIG` 覆盖）。包含双端独立 48 位十六进制令牌、`dataRepoPath`、`hunyuanDir` 和 `dataSync` 拉取记录。
- **Chrome 本机配对文件**：`chrome-extension/src/config.local.js`（已加入 `.gitignore`，由 `pta-cli.mjs setup` 自动生成），也可在面板“连接配对 / 版本”中直接粘贴 `node scripts/pta-cli.mjs pairing --json` 的输出。
- **协议握手**：三端通过 `X-PTA-Protocol: 2` 与 `X-PTA-Client-Version: 2.1.0` 对齐；协议不兼容时服务端返回 HTTP `426 protocol_mismatch`。

```text
paratranz-autofill-2.0/
├─ shared/config.json           # 版本、协议号、端口、扩展 ID（令牌为空）
├─ shared/local-config.mjs      # 本机随机令牌与配置原子读写
├─ chrome-extension/            # 未打包 Chrome 扩展
├─ vscode-bridge/               # VS Code 桥接扩展（v2.1.0）
├─ dsh-gateway/                 # @local/paratranz-autofill-gateway DSH 插件（v2.1.0）
├─ examples/minimal-data-repo/  # 公开示例资料仓库模板
├─ scripts/
│  ├─ pta-cli.mjs               # setup / link-gateway / update / doctor / pairing / export-public
│  ├─ build-chrome-zip.py       # 构建 Chrome ZIP（支持 --out）
│  └─ run-tests.mjs             # 一次运行全部自动化测试
├─ build-vsix.py                # 构建 VSIX（校验版本与空令牌，支持 --out）
└─ docs/
   ├─ DATA-REPO-SPEC.md         # 独立资料仓库结构、版本与离线方案
   ├─ AI-ONBOARDING.md          # AI + 人工可执行接入清单
   └─ DISTRIBUTION-AND-SYNC.md  # 开源发布、历史清理、更新流程与双机指南
```

## 快速开始

在 `chrome-plugin/paratranz-autofill-2.0/` 目录运行：

```bash
# 1. 初始化本机令牌、生成 config.local.js、链接 DSH 网关并尝试安装 VSIX
node scripts/pta-cli.mjs setup --data-repo "<资料仓库路径>"

# 2. 查看环境、链接、资料版本与实时 /health 状态
node scripts/pta-cli.mjs doctor

# 3. 移动仓库或重装 DSH 后，一键修复网关目录链接（不会覆盖普通复制目录）
node scripts/pta-cli.mjs link-gateway --repair

# 4. 统一更新：拉取代码与资料（失败必记录）、重建产物、安装 VSIX、诊断
node scripts/pta-cli.mjs update
```

也可直接用 `node scripts/pta-cli.mjs pairing --json` 生成配对配置，粘贴进 Chrome 面板的“连接配对 / 版本”区。更详细的逐步命令与人工按钮见 [docs/AI-ONBOARDING.md](docs/AI-ONBOARDING.md)。

## 模式与安全边界

- **API 模式**：网页原文 → 有道智云初稿 → DSH 校对（默认 `DeepSeek-V4.1-Flash` / `low`，可在模式选择页改选）→ 保护片段校验 → 填入空译文框。缺凭据时打开 DSH 本机 `/settings` 页面写入 `youdao-draft/default`。
- **APP 模式**：初稿来自本机有道桌面翻译软件调试接口，其余流程与 API 一致。填入后保留软件原文与译文，下一词条提交时由网关先清空再写入。
- **小模型模式（混元 MT3）**：点击并确认后由 DSH 网关按需启动/复用独立 `混元/` 中的 `Hy-MT3-Q5`，即时组装规范、已确认术语与相近例句（不含当前词条答案）；**不允许跳过 DSH 校对**。切换模式或刷新页面时停止模型并核对端口关闭。
- **文档模式**：在 VS Code 中由用户选择译文根目录，按 `_english.yml` → `_simp_chinese.yml` 递归定位并读取实时缓冲区，绝不修改本地文件。
- **自动保存**：默认关闭，仅点击 ParaTranz 网页“保存”按钮一次；仅当经 DSH 校对且无警告/不确定项、用户未改写时允许触发。
- **保护片段校验**：以原文为准核对 `§`、`$...$`、`£...£`、`[...]`、反斜线转义和换行结构，不合格不返回候选。
- **多窗口 VS Code**：第二个 VS Code 窗口检测到 `17654` 已被另一份桥接监听时进入待命模式（不报冲突弹窗），主窗口关闭后自动尝试接管。

## 开发验证与构建

```bash
node scripts/run-tests.mjs
python3 build-vsix.py
python3 scripts/build-chrome-zip.py
node scripts/pta-cli.mjs export-public --dry-run
```

Windows 环境若仅安装了 DSH 内置运行时，请将 `node` / `python3` 替换为 `%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\` 下对应的可执行文件。

## 许可证

代码采用 `MITNC-1.0`（`LicenseRef-MITNC-1.0`），见仓库根目录 `LICENSE`。

## 专题文档

- [独立资料仓库规范](docs/DATA-REPO-SPEC.md)
- [AI + 人工接入清单](docs/AI-ONBOARDING.md)
- [分发、开源清理与双机同步指南](docs/DISTRIBUTION-AND-SYNC.md)
- [DSH 网关接口说明](dsh-gateway/README.md)
- [VS Code 桥接说明](vscode-bridge/README.md)
