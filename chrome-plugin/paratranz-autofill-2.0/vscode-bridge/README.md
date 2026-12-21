# ParaTranz 自动填入 2.0 · VS Code 桥接

这是 ParaTranz-autofill-2.0 的本地文件侧：

- 在 `127.0.0.1:17654` 提供需要令牌鉴权的本机桥接。
- 用户在 VS Code 中选择译文根目录；也可从 Chrome 面板的“选择目录”入口调起同一个文件夹选择框。
- 读取网页文件路径的最后一段，把 `前缀_english.yml` 映射为 `前缀_simp_chinese.yml`，在根目录内递归查找。多个同名候选按网页相对路径后缀消歧，仍不唯一就报错，不擅自选择。
- 打开目标文件后直接读取该文档的实时缓冲区（包括未保存修改），按“键名”返回引号内原文；不写、不保存任何本地文件。
- 未受信任的工作区返回 `workspace_untrusted`。由用户在 VS Code 中授予信任，扩展不绕过该限制。

## 命令

在 VS Code 命令面板运行：

- **ParaTranz 自动填入 2.0：选择译文根目录**
- **ParaTranz 自动填入 2.0：清除译文根目录**
- **ParaTranz 自动填入 2.0：显示桥接日志**

右下角状态栏会显示“桥接就绪”“尚未选择译文目录”或“工作区未受信任”。点击状态栏打开日志。

## 本地接口

请求头必须带 `X-PTA-Token`：

- `GET /health`
- `POST /v1/resolve-entry`，JSON：`{ "webFilePath": "...", "key": "..." }`
- `POST /v1/root/select`，打开 VS Code 的文件夹选择框

错误为 `{ "ok": false, "error": "错误码", "message": "说明", "details": ... }`。
