export const SETTINGS_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>ParaTranz-autofill-2.0 · 有道凭据设置</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
      background: #111318; color: #e6e9ef; font: 14px/1.6 system-ui, "Segoe UI", "Microsoft YaHei", sans-serif; }
    main { width: min(560px, 100%); padding: 24px; border: 1px solid rgba(125,145,180,.32); border-radius: 14px;
      background: #191c22; box-shadow: 0 12px 42px rgba(0,0,0,.42); }
    h1 { margin: 0 0 8px; font-size: 19px; }
    p { margin: 8px 0; color: #aeb8c8; }
    .status { margin: 16px 0; padding: 10px 12px; border-radius: 8px; background: #222733; color: #b8c4d6; }
    .status.ok { background: #153327; color: #a7e3c3; }
    .status.warn { background: #3a321c; color: #f0d98d; }
    .status.error { background: #3a2023; color: #f2aaaa; }
    label { display: block; margin-top: 14px; font-weight: 600; }
    input { width: 100%; margin-top: 5px; padding: 9px 10px; border: 1px solid #4b566d; border-radius: 8px;
      background: #11141a; color: #e6e9ef; font: inherit; }
    input:focus { outline: 2px solid #58a6ff; outline-offset: 1px; }
    .actions { display: flex; gap: 10px; align-items: center; margin-top: 18px; }
    button { padding: 8px 18px; border: 0; border-radius: 8px; background: #2f8fef; color: #fff;
      font: inherit; font-weight: 650; cursor: pointer; }
    button:disabled { opacity: .55; cursor: wait; }
    small { display: block; margin-top: 16px; color: #8795aa; }
  </style>
</head>
<body>
  <main>
    <h1>有道智云凭据</h1>
    <p>仅用于 ParaTranz-autofill-2.0 的 DSH 本地校对网关。凭据直接保存到 DSH 的 <code>youdao-draft/default</code> 记录，不写入 Chrome、VS Code 或项目文件。</p>
    <div id="status" class="status">正在检查凭据状态…</div>
    <form id="form" autocomplete="off">
      <label for="appKey">appKey</label>
      <input id="appKey" name="appKey" type="password" autocomplete="off" spellcheck="false" required>
      <label for="appSecret">appSecret</label>
      <input id="appSecret" name="appSecret" type="password" autocomplete="off" spellcheck="false" required>
      <div class="actions">
        <button id="save" type="submit">保存到 DSH 凭据库</button>
        <span id="hint"></span>
      </div>
    </form>
    <small>本页只在本机回环地址提供。密钥不会出现在响应、日志或翻译请求正文中。保存后可回到 ParaTranz 页面重试。</small>
  </main>
  <script>
    (function () {
      'use strict';
      var token = new URLSearchParams(location.hash.slice(1)).get('token') || '';
      var statusEl = document.getElementById('status');
      var form = document.getElementById('form');
      var save = document.getElementById('save');
      var hint = document.getElementById('hint');
      function setStatus(kind, text) {
        statusEl.className = 'status ' + kind;
        statusEl.textContent = text;
      }
      if (!token) {
        setStatus('warn', '缺少本机设置令牌。请从 ParaTranz 页面右下角黄色提示中的“填写有道凭据”打开本页。');
        save.disabled = true;
        return;
      }
      fetch('api/credentials/status', { headers: { 'X-PTA-Token': token }, cache: 'no-store' })
        .then(function (response) { return response.json(); })
        .then(function (data) {
          if (!data.ok) throw new Error(data.message || data.error || '读取凭据状态失败');
          setStatus(data.configured ? 'ok' : 'warn', data.configured ? '已配置凭据，可回到 ParaTranz 页面使用。' : '尚未配置凭据，请填写 appKey 和 appSecret。');
        })
        .catch(function (error) { setStatus('error', error.message || String(error)); });
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        var appKey = document.getElementById('appKey').value.trim();
        var appSecret = document.getElementById('appSecret').value.trim();
        if (!appKey || !appSecret) {
          setStatus('warn', 'appKey 和 appSecret 都必须填写。');
          return;
        }
        save.disabled = true;
        hint.textContent = '正在保存…';
        fetch('api/credentials', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-PTA-Token': token },
          cache: 'no-store',
          body: JSON.stringify({ appKey: appKey, appSecret: appSecret })
        }).then(function (response) { return response.json(); })
          .then(function (data) {
            if (!data.ok) throw new Error(data.message || data.error || '保存失败');
            document.getElementById('appKey').value = '';
            document.getElementById('appSecret').value = '';
            hint.textContent = '已保存';
            setStatus('ok', '凭据已保存到 DSH 本地凭据库。可回到 ParaTranz 页面重试，不必在此页面重复填写。');
          })
          .catch(function (error) {
            hint.textContent = '';
            setStatus('error', error.message || String(error));
          })
          .finally(function () { save.disabled = false; });
      });
    }());
  </script>
</body>
</html>
`
