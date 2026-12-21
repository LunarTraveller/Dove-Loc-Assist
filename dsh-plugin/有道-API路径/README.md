# 有道翻译

本地 DSH 插件，为当前 profile 提供两类能力：

- `youdao_draft`：**文本初译**。保护游戏本地化标记后，把英文片段发送到有道文本翻译 API，返回简体中文初稿。
- `youdao_file_upload`、`youdao_file_status`、`youdao_file_download`：**文档批量翻译**。按有道文档翻译 API 上传、查询、下载，上传时固定 `domain=0`（通用/常规领域）。

两者返回的都是**未校对机器翻译**，供主代理按 `翻译规范.txt`、术语资料和已有汉化继续校对，不能直接当作最终译文。

## 文本初译：`youdao_draft`

- 向 `https://openapi.youdao.com/api` 发 HTTPS 表单 POST，固定 `from=en`、`to=zh-CHS`、`strict=true`。使用 v3 签名；密钥不随请求发送。
- 原文最长 5000 字符。
- 发送前用 `{{0}}` 等占位符保护 `§Y`/`§!` 颜色码、`$...$` 变量、`£...£` 图标引用、`[...]` 引用、`\n` 等反斜线转义。返回后逐项检查并还原。
- 如果花括号占位符缺失、重复或被改写，先用 `<ph id="n"/>` 占位符重试；仍失败时自动改为“按保护片段切分、逐段翻译”，并在 `warnings` 中注明。
- 检测到旧式单个 `£XXX` 时在 `warnings` 中提醒校对，不自动修改这个图标引用。
- 文本初译不加文档接口的数值 `domain`。有道文本接口的领域参数是字符串（游戏为 `game`），与文档上传接口的 `0..4` 不是同一套取值；本项目文本初译仍由校对阶段处理术语与风格。

## 文档批量翻译

三个工具共用同一个任务目录。任务记录名为 `youdao-file-job.json`，只保存文件路径、流水号、流程状态、结果路径和摘要，不保存凭据或译文正文。当前任务记录格式版本为 **2**；插件只读取这个版本，且记录的 `domain` 必须与当前设置 `0` 一致，手工改坏、旧版 `domain=4` 的记录或不匹配的内容会报 `JOB_CORRUPT`，不会猜测结构继续调用。旧任务记录仍原样保留，但不会再被当作可续传任务读取。

### 使用顺序

以下 JSON 中的 `D:/work` 只是绝对路径示例，请替换为本机实际目录；插件本身不绑定盘符或用户名。

1. `youdao_file_upload`：提交一批本地文档。

   ```json
   {
     "inputPaths": ["D:/work/待翻译文档"],
     "outputDir": "D:/work/有道文档任务/adastra-01",
     "recursive": false
   }
   ```

   - 所有路径必须是绝对路径。新建任务时 `inputPaths` 必填，可混合文件与目录；目录默认只扫描当前层，`recursive=true` 才递归。
   - `outputDir` 会自动创建；若其中已经存在任务记录且没有设 `resume=true`，工具会拒绝再次上传。续查、续下应使用后两个工具，而不是新开任务重复提交。
   - 工具先检查整批输入，再创建任务记录，然后逐份上传。每份文档在发请求前先记为 `uploading` 并落盘，成功后才写 `flownumber` 并记为 `uploaded`。
   - 有道明确返回业务拒绝时记为 `failed`，继续处理下一份。网络错误、超时、取消或无法解析的成功响应可能发生在服务端已受理之后：该份记为 `uncertain`，停止继续发送后续文件（仍保持 `queued`），**绝不自动重发**，以免重复计费。用 `youdao_file_status` 查询已经拿到的 `flownumber`；`uncertain` 应由人工核对，不当成确定失败。
   - 进程中断或取消后，用 `resume=true` 继续**原任务**：只重发确认从未发出的 `queued` 项；`retryFailed=true` 可显式重试有道已明确拒绝的 `failed` 项。两者都不会重试 `uploading/uncertain`。续传示例：

     ```json
     {
       "outputDir": "D:/work/有道文档任务/adastra-01",
       "resume": true,
       "retryFailed": false
     }
     ```

   - 同一任务目录同一时间只允许一个插件调用修改清单；并发调用会得到 `JOB_BUSY`，不会互相覆盖状态。锁带持有进程 PID 和随机 owner token：持有进程仍存活时不会因为调用耗时长而被抢锁；释放时会核对 token，不会删掉别人的锁。持有进程已退出留下的锁会被下一次调用校验后清理；锁路径不是可识别的普通锁文件时会报 `JOB_LOCK_UNREADABLE`，需人工检查，不会无限重试。

2. `youdao_file_status`：查询进度。

   ```json
   {
     "outputDir": "D:/work/有道文档任务/adastra-01",
     "waitMs": 60000
   }
   ```

   - `waitMs` 默认 60000、最大 300000。大于 0 时，预算包含网络查询本身：每项查询只获得剩余预算的等待时间，预算耗尽不再发起下一项。设为 0 只查询一轮，每项仍受单次查询超时约束。全部到达终态或预算用尽即返回。
   - 查询会更新任务记录，不会再次上传，也不会下载。可安全重复调用。

3. `youdao_file_download`：下载已完成译文。

   ```json
   {
     "outputDir": "D:/work/有道文档任务/adastra-01"
   }
   ```

   - 只下载进度为 `status=4`（已完成）的条目；未完成或失败的文件不会下载。
   - 下载按二进制流处理：边读边写入任务目录中的唯一临时文件，同时计算 SHA-256 并累计字节数，超过 **256MiB** 立刻中止并清理，不把整份译文留在内存。`Content-Length` 只用于提前拒绝，缺失或虚报仍受实际流计数约束。
   - 保存前按 Content-Type 和文件头做防护：拒绝文本/HTML/错误 JSON；`word/ppt` 接受 OOXML ZIP 或旧版 OLE 容器，`xlsx` 要求 ZIP 容器，`pdf` 要求 `%PDF-`。这是容器/魔数级检查，不是对完整文档结构或子类型的证明（例如 DOCX/XLSX 都是 ZIP 容器），不能替代最终打开校验。
   - 译文保存在任务目录，文件名形如 `原文件名.zh-CHS.docx`；按实际返回的容器选择 OOXML/旧版 OLE 扩展名。保存使用排他发布，绝不覆盖已有文件；清单创建后才出现或保存瞬间才出现的同名文件也会避让，追加 `-2`、`-3`。成功后清单记录 `resultPath`、字节数和 SHA-256；已下载条目会跳过，可安全重复调用。
   - 某份下载失败会记入 `downloadError`，下次调用会再次尝试该项。任务目录里来历不明的已有文件不会被当作已下载译文。

### 文档接口参数

| 接口 | 地址 | 主要参数 |
| --- | --- | --- |
| 上传 | `https://openapi.youdao.com/file_trans/upload` | `q`（Base64）、`fileName`、`fileType`、`langFrom=en`、`langTo=zh-CHS`、**`domain=0`**、签名参数 |
| 查询 | `https://openapi.youdao.com/file_trans/query` | `flownumber`、签名参数 |
| 下载 | `https://openapi.youdao.com/file_trans/download` | `flownumber`、`downloadFileType`、签名参数 |

- 三个接口均为 HTTPS 表单 POST、UTF-8、`docType=json`、`signType=v3`。
- 只有上传带 `domain=0`（通用/常规领域）；查询和下载按官方字段表不带 `domain`。上传不发送 `llmOptions`/`imageTrans`，即使用默认的非大模型文档翻译，符合领域参数仅在中英互译、非大模型场景生效的说明。
- 签名公式为 `sha256(appKey + input + salt + curtime + appSecret)`。上传的 `input` 取 Base64(q) 前 10 字符 + Base64 长度 + 后 10 字符（长度不超过 20 时取完整值）；查询和下载的 `input` 同样处理 `flownumber`。每次请求使用新的 UUID salt。
- 官方说明：<https://ai.youdao.com/DOCSIRMA/html/trans/api/wdfy/>。

### 格式与限制

- 文档 API 的“接口调用参数”表列出上传 `docx/pdf/doc/jpg/png/bmp/ppt/pptx/xlsx`、下载类型 `word/ppt/xlsx/pdf`；插件按该表校验并提交，并把 `.jpeg` 当作 `jpg`。同页“服务配置”和[官方 FAQ](https://ai.youdao.com/DOCSIRMA/html/trans/faq/wdfy/) 的口径更窄（FAQ 只列上传到 ppt/pptx、下载 word/ppt），官方资料存在版本差异；**本轮未真实调用账户验证每种格式**，实际开通与返回格式以有道接口结果为准。**不支持 YML/YAML/JSON/TXT**，不要只改扩展名。
- 单份文档 Base64 编码后上限按 40M 校验；空文件在联网前拒绝。整批逐份上传，不在内存中同时保留整批文件。
- 插件提交的下载类型映射是 `docx/doc → word`，`pptx/ppt → ppt`，`xlsx → xlsx`，`pdf/jpg/jpeg/png/bmp → pdf`；保存扩展名再由实际文件签名决定（如 word 的 ZIP 存 `.docx`、OLE 存 `.doc`）。这个映射是依据参数表实现的请求选择，不是对账户实际开通格式的保证。
- 有道文档 API 是整份文档翻译，不读取本项目术语本，也不提供 `youdao_draft` 的保护占位符。对带 `§`、`$`、`£`、`[]` 的游戏 YML，应该先走 [YML 批量转换方案](docs/YML批量转换方案.md)，不要把 YML 直接上传后期待无损结构还原。
- 文档接口要求应用绑定“文档翻译”服务。批量上传的 `domain=0` 是通用/常规领域，不再请求游戏领域；未开通文档翻译服务时仍会返回有道业务错误码。

## 凭据

插件在每次调用时读取同一条 DSH 本地凭据记录：

```text
youdao-draft/default
kind: grant
payload:
  appKey: 你的有道应用ID
  appSecret: 你的有道应用密钥
```

在[有道智云控制台](https://ai.youdao.com/console)创建平台类型为 **API** 的应用。只用文本初译时绑定“文本翻译”；使用文档批量翻译时还要绑定“文档翻译”。不要把密钥写进插件配置、任务记录、翻译规范或聊天消息。

## 安装状态与停用

由工作区的 bundle 通过 DSH 的 `plugin_manager` 安装；条目 id 为 `youdao-draft`。停用该插件会移除上述四个工具，不会改动翻译资料或已下载的文档。

## 数据与费用

- `youdao_draft` 只发送传入的文本片段；它自身不读取工作区文件。
- 文档工具会读取 `inputPaths` 指定路径的文件并把整个文档内容发送到 `openapi.youdao.com`。上传是计费操作，文本和文档接口的额度由有道账户规则决定。
- 返回的初稿/译文会留在工具结果、任务记录或任务目录中；校对和确认前不要写入“已确认”翻译记忆。
- 网络错误、超时、未配置凭据、额度不足或有道错误码会返回明确的中文说明。响应丢失或读取响应时超时/取消，无法判断上传是否已经受理：对应条目记为 `uncertain`，插件不自动重试，必须人工核对。

## 本地验证

在仓库根目录运行。以下命令使用 DSH 自带的 Node；如果 `node` 已在 PATH 中，也可以直接运行 `node --test`。

```powershell
$node = Join-Path $env:USERPROFILE '.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
& $node --test '.\dsh-plugin\有道-API路径\test\*.test.mjs'
```

单元测试使用模拟 HTTP，不访问有道、不消耗额度。真实调用还取决于当前账户是否已绑定文档翻译服务。
