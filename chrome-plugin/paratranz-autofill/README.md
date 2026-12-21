# ParaTranz 本地译文自动填入

一个由两部分组成的本地小工具：

- **Chrome 扩展**：停留在 ParaTranz 词条页时，读取当前选中的“键名”；开关开启且译文框为空时，向本机查询并自动填入。
- **VS Code 扩展**：在 `127.0.0.1:17653` 提供只读桥接，实时读取 VS Code **当前活动文件编辑器**的缓冲区（包括尚未保存的修改），按键名取出该行双引号内的原始文本。

已在当前电脑安装并开启。Chrome 窗口右下角的面板是手动开关；VS Code 右下角状态栏显示“ParaTranz 自动填入：桥接就绪”。

![Chrome 自动填入验证](docs/chrome-autofill.webp)

## 当前怎么用

1. 在 VS Code 中让要读取的本地化文件保持为**当前活动编辑器**。当前确认版是 `dsh-plugin/有道-API路径/批量文本测试/结果/adastra_l_simp_chinese.yml`（相对仓库根目录）。标题上的圆点表示尚有未保存修改，这是正常的：桥接读的就是实时缓冲区，不要求先保存。
2. 在 Chrome 的 ParaTranz 词条页，译文框为空且可编辑时，工具会按“键名”去当前 VS Code 文件里查找同键名，并把双引号内的文本原样填入。
3. 看 Chrome 右下角面板的状态，检查译文后，**由你手动点击 ParaTranz 的“保存”**。
4. 点面板上的开关即可暂停或恢复。开关状态会保存，刷新页面或再开 ParaTranz 页面仍然生效。

当前面板状态为“开”。本机验证时填入的是你确认要用的**本地文件中的已有中文译文**，不是网页上的英文原文。例如：

| 键名 | VS Code 文件行号 | 自动填入的内容 |
| --- | ---: | --- |
| `adastra_focus_130.hint:0` | 123 | `在首都颁布§Y太空探索计划§!决议。` |
| `adastra_focus_130.lore:0` | 124 | `它永远不会离开这个恒星系。它也不需要——它只是一个开始。` |
| `adastra_focus_130.fail:0` | 125 | `发射科研船` |

## 行为与安全边界

- **只填空框**：当前译文不是空白时跳过，不改动已有内容。
- **不抢用户的编辑**：网络查询期间如果你已经开始输入、切换词条或关闭开关，返回结果会被丢弃，不会覆盖。
- **一次一个词条**：同一次开启期间，每个键最多自动填一次。填入后你手动改写或清空，它不会强行改回；切到别的词条再回来，或关一下再开，可以重试。
- **只填草稿，不提交**：通过向真实译文输入框发送输入事件来填入，让 ParaTranz 自己的页面逻辑接收新草稿；不会点击“保存”、审核或任何提交按钮。截图中的“从未修改过”和仍可点击的“保存”也表明尚未提交。
- **原样保留排版与转义**：例如本地文件里的 `\n` 会以两个字符的原文保留，不转换成真实换行；`§Y`、`£...£` 等标记不变。
- **实时、只读**：VS Code 桥接调用 `TextDocument.getText()`，不写文件、不保存文件。服务只监听 `127.0.0.1`，读取需要随机令牌，只提供健康检查与按键查询，不接受写入。
- **不是翻译器**：它不翻译、不润色，也不校对；只是把本地已有译文搬进对应的空草稿框。

状态说明：

- 绿色“已填入第 N 行 · 文件名（未保存）”：成功。
- “译文框已有内容，未改动”：空框保护，原有译文或恢复出的草稿不会被覆盖。
- “已手动修改，不再自动覆盖”／“已清空，不再自动回填…”：一次自动填入后，尊重你的手动改动。
- 黄色“当前文件未找到此键”：VS Code 当前标签页不是包含该键的文件；检查活动编辑器，或确认这个键还没有写进本地译文。
- 红色“未连接 VS Code 桥接”：VS Code 没运行、桥接扩展未激活，或 VS Code 窗口在重启后尚未完成加载。恢复后会自动重试空框。

## 当前安装情况

- **VS Code 扩展**：`local-tools.paratranz-autofill-bridge` v0.1.0，已通过 VSIX 安装到用户扩展目录。安装包在 `dist/paratranz-autofill-bridge-0.1.0.vsix`。
- **Chrome 扩展**：“ParaTranz 本地译文自动填入” v0.1.0，ID 为 `kbajpnhpgplcflaafechjnghgfppjjjo`，作为未打包扩展从本目录的 `chrome-extension/` 加载。
- 为加载该扩展，Chrome 的“开发者模式”已开启。Chrome 的“加载已解压的扩展程序”记录的是所选文件夹的绝对位置，不会随仓库移动自动更新：当前应选择 `chrome-plugin/paratranz-autofill/chrome-extension/`（相对仓库根目录）。移动仓库、换设备或旧目录停用后，要在 `chrome://extensions` 的该扩展卡片里重新选择新位置的 `chrome-extension` 文件夹；旧备份目录不能作为长期来源。
- VS Code 侧只装入了本工具自己的桥接扩展，没有装第三方软件。VS Code 窗口仍保持你原来的未保存状态，原文件没有被修改或保存。

## 组成与目录

```text
paratranz-autofill/
├─ chrome-extension/           # 直接加载到 Chrome 的未打包扩展
│  ├─ manifest.json            # 固定扩展 ID、权限、只匹配 paratranz.cn 的词条路径
│  ├─ background.js            # 扩展服务工作线程：携带令牌请求本机回环桥接
│  ├─ content.js               # 注入 ParaTranz 页面：右下角开关、空框检测、键名读取、填草稿
│  └─ icons/
├─ vscode-bridge/              # VS Code 扩展源码
│  ├─ extension.js             # 激活时启动本地只读服务、状态栏提示
│  ├─ src/bridge-server.js     # 回环 HTTP 服务、鉴权、只允许读取
│  ├─ src/loc-parser.js        # 本地化 YAML 行解析：键 -> 引号内原文（不解码转义）
│  └─ test/                    # 自动化测试
├─ dist/paratranz-autofill-bridge-0.1.0.vsix
├─ build-vsix.py               # 重新打包 VS Code 扩展
├─ docs/                       # 本次验证截图
└─ README.md
```

读取链路：ParaTranz 页面（`content.js`）→ Chrome 扩展后台 → `http://127.0.0.1:17653/lookup?key=...` → VS Code 扩展 → 当前活动文档的实时文本 → 按行精确匹配键名 → 返回该行双引号内的原始字符串。页面里展示键名的位置与真正的 `textarea.translation` 是通过当前选中词条关联的；切换词条时监视器发现新键，再查新键。

## 检查、维护与卸载

- **查看桥接日志**：点击 VS Code 右下角“ParaTranz 自动填入：桥接就绪”，会打开“ParaTranz 自动填入桥接”输出面板；或命令面板搜索“ParaTranz 自动填入：显示桥接日志”。
- **改过源码后**：Chrome 去 `chrome://extensions`，点本扩展卡片上的重新加载按钮，再刷新 ParaTranz 标签页；VS Code 侧重打包 `python build-vsix.py` 后重新 `code --install-extension <vsix> --force`，再重载窗口。
- **重新安装到另一台电脑**：
  1. VS Code 安装 `dist/paratranz-autofill-bridge-0.1.0.vsix`。
  2. Chrome 打开 `chrome://extensions`，开启右上角“开发者模式”，选“加载未打包的扩展程序”，选择 `chrome-extension` 文件夹。
  3. 重载或重新打开 ParaTranz 词条页。Chrome 扩展的固定公钥保证扩展 ID 一致，桥接令牌也已配对。
- **卸载**：Chrome 扩展页移除该扩展即可；VS Code 可运行 `code --uninstall-extension local-tools.paratranz-autofill-bridge`。关闭或卸载任一侧后，另一侧不会修改任何文件或网页；关掉 Chrome 开关即可立即停止自动填入。
- **限制**：当前解析器针对本工作区的 Paradox 单行双引号本地化格式。只查询当前活动编辑器，不扫描其他标签页或磁盘上的所有文件。它是为当前已登录的 ParaTranz 页面和同机 VS Code 设计的，不代替 ParaTranz 的保存/审核流程。

## 已验证

- 单元/集成测试通过：当前文件解析出 720 个键；`adastra_focus_130.hint:0` 位于第 123 行；转义引号、字面 `\n`、BOM、注释、鉴权、缺失键、无活动文档等路径通过。
- 真实桥接查询返回 VS Code 当前缓冲区的 `isDirty: true`，并返回第 123 行的中文译文。
- 在 Chrome 真实页面中：
  - 译文框已有内容时，显示“译文框已有内容，未改动”，原文未变。
  - 关闭开关后选中一个新的空译文框，等待后仍为空，状态“已关闭”。
  - 重新开启后，空框自动出现本地第 124 行、第 125 行译文；不再手动切换开关，继续选择另一个从未填过的空词条时也能自动填入。
  - 填入后页面仍显示“从未修改过”、保存按钮可用；全程没有点击保存，也没有向 ParaTranz 提交任何译文。
