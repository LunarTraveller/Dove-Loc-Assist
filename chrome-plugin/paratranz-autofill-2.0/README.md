# ParaTranz-autofill-2.0

界面显示名：**ParaTranz自动装弹机**。工程名、包名、扩展 ID 和回环接口仍保持 `ParaTranz-autofill-2.0` 不变。

这是 [重构方案](重构方案.md) 对应的独立实现。旧版 `chrome-plugin/paratranz-autofill/` 保持不动；本目录包含 Chrome 扩展、VS Code 桥接和 DSH 校对网关三个组件。

## 已实现的能力

- **Chrome 扩展**：保留右下角 Shadow DOM 面板，启动后要求选择 API／APP／文档模式；小模型模式仅显示为待部署设备启用。模式选择页底部有“模型与思考强度”展开式开关，默认选中 DeepSeek-V4.1-Flash 与 low；展开后可从 DSH 当前 DeepSeek Account 模型目录改选模型和该模型支持的思考强度（当前目录包含 DeepSeek-V4.1-Flash、DeepSeek-V4-Pro）。它只影响本插件后续的 DSH 校对，不改 DSH 交互默认模型；跳过校对时不调用模型。选择保存在浏览器本地。面板默认深色，标题栏的“浅色／深色”按钮可切换到近似 ParaTranz 白天模式的白底、浅蓝边界、蓝色突出色调；选择保存在浏览器本地，刷新页面后沿用。有自动填入开关、跳过校对小复选框、自动保存小复选框、黄色警告区和分阶段状态。文档模式的“选择译文目录”打开 **Chrome 内的图形目录选择器**：可点快捷位置／磁盘、逐层点击文件夹、上一级或直接输入路径，确认后由 VS Code 桥接校验并保存根目录，不需要切到 VS Code 原生对话框。
- **文档模式**：按网页“文件”的 `_english.yml` → `_simp_chinese.yml` 规则在 VS Code 指定目录内递归查找，打开目标文件并读取其实时缓冲区。支持同名候选后缀消歧、歧义报告、重复键拒绝、空译文拒绝和工作区未受信任提示。
- **API 模式**：经 DSH 统一网关调用有道初译，默认逐条校对**使用 DeepSeek-V4.1-Flash、思考强度 low**（DSH 路由 `deepseek-account / deepseek-flash`，不跟随 DSH 的交互默认模型）；可在模式选择页底部自行改选模型与强度，校对失败不填入初稿。用户主动勾选“跳过校对”后才可只填有道初稿，醒目标注“未校对”，并永久禁止自动保存。
- **APP 模式**：初始稿改由本机运行的有道翻译软件生成，其余流程与 API 模式一致：Chrome 从 ParaTranz 读取原文 → DSH 网关经本机调试接口写入有道翻译软件原文框 → 等待本次新请求完成并读取译文 → DSH 校对与保护片段校验 → 填入网页。不要求有道智云 API 凭据，但与 API 模式一样必须经过 DSH 网关；只有用户显式跳过校对时才可填入未校对的软件初稿。网页填入成功后，**有道翻译软件中的原文和译文保留不变**，方便继续查看。下一个网页词条启动 APP 任务时，网关先清空软件原文框一次，再写入新的原文；如果无法确认清空，则不写入新原文并报错。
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

端口：VS Code 桥接 `127.0.0.1:17654`，DSH 网关 `127.0.0.1:17655`。旧版占用的 `17653` 不复用。Chrome 2.0 使用新的扩展公钥和来源，不复用旧插件 ID。APP 模式由 DSH 网关访问有道翻译软件自带的本机调试入口（当前实测版本 11.3.16.0 为 `127.0.0.1:65123`）；不需要扩展直接访问该端口。

## 安装/启用

1. **DSH 网关**：将 `dsh-gateway` 作为本地 bundle 安装到当前 profile（开发时由 DSH `plugin_manager.install_bundle` 安装并校验 `/health`）。安装或更新本插件的代码后，如 HMR 未重新激活，可重启 DSH；DSH 未运行就不能进行 API 或 APP 模式，包括只取初稿。
2. **VS Code 2.0**：运行 `D:\软件\Microsoft VS Code\bin\code.cmd --install-extension <本目录>\dist\paratranz-autofill-bridge-2.0.0.vsix --force`，随后重新加载 VS Code 窗口。它沿用旧桥接的扩展 ID，所以会替换旧版；状态栏显示“ParaTranz自动装弹机：桥接就绪”。
3. **Chrome 2.0**：在 `chrome://extensions` 关闭或移除旧版“ParaTranz 本地译文自动填入”，避免两个面板同时出现；开启开发者模式，“加载已解压的扩展程序”选择本目录的 `chrome-extension/`。刷新已有 ParaTranz 标签页。
4. 打开 ParaTranz 词条页，在右下角选择模式。文档模式点黄色提示中的“选择译文目录”，在 Chrome 弹出的图形选择器里进入包含译文的目录并点“选择当前目录”。VS Code 右下角“尚未选择译文目录”现在也直接打开原生文件选择框，不再打开只读日志；VS Code 命令面板的同名命令仍可使用。API 模式首次缺凭据时从黄色提示打开设置页，填写后回页面等待自动重试。
5. 使用 APP 模式前，先启动本机有道翻译并打开文本翻译主窗口。网关默认读取 `http://127.0.0.1:65123/json/list` 中标题含“主窗口”的页面。该调试入口是有道客户端的内部接口，关闭有道、版本升级或页面结构变化都可能导致取稿失败；网关会明确报错，不会退回 API 或使用旧译文。面板支持“跳过校对，只填有道初稿”，与 API 模式的未校对标记、禁止自动保存规则一致。

## 使用边界

- API 默认：网页原文 → 有道初稿 → DSH 校对 → 保护校验 → 填入网页空译文框。
- APP 默认：网页原文 → 有道翻译软件初稿 → DSH 校对 → 保护校验 → 填入网页空译文框，软件原文与译文保持可见。下一词条到来时先清空软件原文框一次，再写入新原文。单并发使用软件的唯一原文框；每轮必须观察到新的翻译请求编号和稳定的本次译文，不能只凭“已经过了一秒”或“旧译文非空”读取。
- 不主动覆盖已经非空的译文框；用户在请求期间输入或改写时尊重其内容；切换词条、模式或关闭开关会丢弃旧结果并请求取消 API／APP 任务。
- “跳过校对”只绕开模型校对；无论 API 初译还是有道翻译软件取稿，都仍经 DSH 网关，不会在 DSH 未运行时偷偷直连有道。APP 模式不读取有道智云 API 凭据。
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
