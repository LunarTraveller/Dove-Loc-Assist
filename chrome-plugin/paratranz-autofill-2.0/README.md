# ParaTranz-autofill-2.0

这是 [重构方案](重构方案.md) 对应的独立实现。旧版 `chrome-plugin/paratranz-autofill/` 保持不动；本目录包含 Chrome 扩展、VS Code 桥接和 DSH 校对网关三个组件。

## 已实现的能力

- **Chrome 扩展**：保留右下角深色 Shadow DOM 面板，启动后要求选择 API／文档模式；小模型模式仅显示为待部署设备启用。有自动填入开关、跳过校对小复选框、自动保存小复选框、黄色警告区和分阶段状态。
- **文档模式**：按网页“文件”的 `_english.yml` → `_simp_chinese.yml` 规则在 VS Code 指定目录内递归查找，打开目标文件并读取其实时缓冲区。支持同名候选后缀消歧、歧义报告、重复键拒绝、空译文拒绝和工作区未受信任提示。
- **API 模式**：经 DSH 统一网关调用有道初译，默认由 DSH 当前默认模型逐条校对；校对失败不填入初稿。用户主动勾选“跳过校对”后才可只填有道初稿，醒目标注“未校对”，并永久禁止自动保存。
- **凭据设置页**：缺凭据时显示黄色提示和“填写有道凭据”链接，打开 DSH 网关的本机专用页面，表单直接写入 `youdao-draft/default`，没有额外的明文填写文件。
- **自动保存**：默认关闭，只针对 ParaTranz 网页的“保存”按钮；只在经 DSH 校对、无警告／不确定项、用户未改写、页面对应按钮仍可用时点击一次。只有观察页面保存提示才报告成功；失败、无提示或状态变化均停止并请用户手动检查。
- **保护片段**：有道阶段先保护再还原；最终网关以原文为准校验 `§`、`$...$`、`£...£`、`[...]`、反斜杠转义和换行的数量与完整结构，失败不返回候选。
- **小模型预留**：本轮不调用混元；仅预留统一校对器和占位符校验边界，待另一台设备接入。

## 目录

```text
paratranz-autofill-2.0/
├─ 重构方案.md
├─ shared/config.json           # 回环端口、本机鉴权令牌、Chrome 扩展来源
├─ chrome-extension/            # 直接加载的未打包 Chrome 扩展
├─ vscode-bridge/               # VS Code 2.0 扩展源码和测试
├─ dsh-gateway/                 # @local/paratranz-autofill-gateway DSH 插件
├─ build-vsix.py                # 构建 dist/paratranz-autofill-bridge-2.0.0.vsix
├─ scripts/build-chrome-zip.py  # 构建 Chrome 目录压缩包
├─ scripts/run-tests.mjs        # 一次运行全部测试
└─ dist/                        # 构建产物
```

端口：VS Code 桥接 `127.0.0.1:17654`，DSH 网关 `127.0.0.1:17655`。旧版占用的 `17653` 不复用。Chrome 2.0 使用新的扩展公钥和来源，不复用旧插件 ID。

## 安装/启用

1. **DSH 网关**：将 `dsh-gateway` 作为本地 bundle 安装到当前 profile（开发时由 DSH `plugin_manager.install_bundle` 安装并校验 `/health`）。安装或更新本插件的代码后，如 HMR 未重新激活，可重启 DSH；DSH 未运行就不能进行 API 模式，包括只取有道初稿。
2. **VS Code 2.0**：运行 `D:\软件\Microsoft VS Code\bin\code.cmd --install-extension <本目录>\dist\paratranz-autofill-bridge-2.0.0.vsix --force`，随后重新加载 VS Code 窗口。它沿用旧桥接的扩展 ID，所以会替换旧版；状态栏显示“ParaTranz 2.0”。
3. **Chrome 2.0**：在 `chrome://extensions` 关闭或移除旧版“ParaTranz 本地译文自动填入”，避免两个面板同时出现；开启开发者模式，“加载已解压的扩展程序”选择本目录的 `chrome-extension/`。刷新已有 ParaTranz 标签页。
4. 打开 ParaTranz 词条页，在右下角选择模式。文档模式点“选择译文目录”或使用 VS Code 命令面板的“ParaTranz 自动填入 2.0：选择译文根目录”。API 模式首次缺凭据时从黄色提示打开设置页，填写后回页面等待自动重试。

## 使用边界

- API 默认：网页原文 → 有道初稿 → DSH 校对 → 保护校验 → 填入网页空译文框。
- 不主动覆盖已经非空的译文框；用户在请求期间输入或改写时尊重其内容；切换词条、模式或关闭开关会丢弃旧结果并请求取消 API 任务。
- “跳过校对”只绕开模型校对，有道初译仍经 DSH 网关，不会在 DSH 未运行时偷偷直连有道。
- 自动保存不提交审核，不保存 VS Code 本地文件，不写入任何已确认翻译记忆。跳过校对的初稿、带警告／不确定项的结果永不自动保存。
- 页面适配器当前保留多种 DOM 线索（`textarea.translation`、旧 `context-tab` 键选择器、`original/source` 字段及兼容性 Vue 模型回退）。如 ParaTranz 改版导致读不到原文或文件，界面会明确报错而不是用截断词条或猜测文本继续。

## 开发验证

在本目录运行：

```powershell
$node = 'C:\Users\ASUS\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
& $node .\scripts\run-tests.mjs
& 'C:\Users\ASUS\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe' .\build-vsix.py
& 'C:\Users\ASUS\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe' .\scripts\build-chrome-zip.py
```

各组件另有 README 说明接口和细节。真实页面、真实 VS Code 窗口、真实模型调用的验证范围记录在项目进度与本文件“验证记录”中；单元测试通过不等于每个现场步骤都已验证。

## 验证记录

见 [验证记录.md](验证记录.md)。
