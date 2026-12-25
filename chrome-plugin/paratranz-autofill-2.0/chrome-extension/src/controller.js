(function attachController(root) {
  'use strict';

  const MODES = ['api', 'app', 'document', 'small'];
  const GATEWAY_MODES = ['api', 'app', 'small'];
  const LABELS = { api: 'API 模式', app: 'APP 模式', document: '文档模式', small: '小模型模式' };
  const UNVERIFIED_WARNING = '有道机器初稿，尚未经过 DSH 校对，请自行校对。';
  const isGatewayMode = value => GATEWAY_MODES.includes(value);

  function sanitizeProofreadTarget(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    if (typeof value.provider !== 'string' || !value.provider.trim() ||
        typeof value.model !== 'string' || !value.model.trim()) return null;
    if (value.reasoningEffort !== undefined && value.reasoningEffort !== null &&
        typeof value.reasoningEffort !== 'string') return null;
    return {
      provider: value.provider,
      model: value.model,
      ...(typeof value.name === 'string' && value.name ? { name: value.name } : {}),
      ...(value.reasoningEffort ? { reasoningEffort: value.reasoningEffort } : {})
    };
  }

  function stripProofreadTarget(value) {
    return {
      provider: value.provider,
      model: value.model,
      ...(value.reasoningEffort ? { reasoningEffort: value.reasoningEffort } : {})
    };
  }

  function sameProofreadTarget(left, right) {
    return Boolean(left && right && left.provider === right.provider && left.model === right.model &&
      (left.reasoningEffort || '') === (right.reasoningEffort || ''));
  }

  function createController(deps) {
    const page = deps.page;
    const ui = deps.ui;
    const transport = deps.transport;
    const storage = deps.storage;
    const openSettings = deps.openSettings || (() => Promise.resolve({ ok: false }));
    const pairing = deps.pairing || {
      getLocalConfig: () => Promise.resolve({ ok: false, error: 'pairing_unavailable' }),
      setLocalConfig: () => Promise.resolve({ ok: false, error: 'pairing_unavailable' }),
      clearLocalConfig: () => Promise.resolve({ ok: false, error: 'pairing_unavailable' })
    };
    const clientConfig = deps.config || (root && root.PTA2 && root.PTA2.config) || {
      version: '2.1.0',
      protocolVersion: 2,
      minProtocolVersion: 2
    };
    const expectedProtocol = Number.isInteger(clientConfig.protocolVersion) ? clientConfig.protocolVersion : 2;
    const now = deps.now || Date.now;
    const retryDelay = deps.retryDelay || 1800;
    const autoSaveTimeout = deps.autoSaveTimeout || 8000;
    const confirmAction = typeof deps.confirmAction === 'function'
      ? deps.confirmAction
      : (typeof ui.confirmAction === 'function' ? options => ui.confirmAction(options) : () => Promise.resolve(false));

    let initialized = false;
    let enabled = true;
    let mode = null;
    let autoSave = false;
    let skipProofread = false;
    let lastSeen = null;
    let handled = null;
    let lastFailure = null;
    let active = null;
    let bridgeStatus = null;
    let bridgeHealthChecked = false;
    let gatewayStatus = null;
    let gatewayNoticeWarning = null;
    let pairingInfo = null;
    let pairingStatus = 'idle';
    let pairingMessage = '';
    let warningCache = '';
    let lastDocumentInfo = null;
    let theme = 'dark';
    let proofreadTarget = null;
    let proofreadOptions = null;
    let proofreadCatalogStatus = 'idle';
    let proofreadOptionsPromise = null;
    let modeTransition = false;
    let switchingFromSmall = null;
    let stopWarning = null;

    function persistSession() {
      return storage.setSession({ mode, skipProofread: isGatewayMode(mode) ? skipProofread : false }).catch(() => {});
    }

    function syncUi() {
      ui.setSession({
        enabled,
        mode,
        autoSave,
        skipProofread: isGatewayMode(mode) ? skipProofread : false,
        theme,
        proofreadTarget,
        proofreadOptions,
        proofreadCatalogStatus,
        bridgeStatus,
        gatewayStatus,
        pairingInfo,
        pairingStatus,
        pairingMessage,
        clientVersion: clientConfig.version || '2.1.0',
        protocolVersion: expectedProtocol
      });
    }

    function showWarning(warning) {
      if (stopWarning) {
        if (warning && warning !== stopWarning) return;
        warning = stopWarning;
      }
      if (!warning) {
        if (gatewayNoticeWarning) {
          warning = gatewayNoticeWarning;
        } else {
          if (warningCache !== '') {
            warningCache = '';
            ui.setWarning(null);
          }
          return;
        }
      }
      const signature = JSON.stringify({ text: warning.text, actions: (warning.actions || []).map(action => action.kind) });
      if (signature === warningCache) return;
      warningCache = signature;
      ui.setWarning(warning);
    }

    function checkProtocolCompatibility(health, serviceLabel) {
      const received = health && health.protocolVersion;
      const minRequired = health && health.minProtocolVersion;
      const receivedVersion = health && health.version ? `（服务版本 ${health.version}）` : '';
      if (typeof received !== 'number' || !Number.isInteger(received) || received !== expectedProtocol) {
        const display = received === undefined || received === null ? '旧版/未提供' : `v${received}`;
        return {
          ok: false,
          error: 'protocol_mismatch',
          expectedProtocol,
          receivedProtocol: received ?? null,
          message: `${serviceLabel}协议版本不匹配${receivedVersion}：当前扩展需要协议 v${expectedProtocol}，服务返回 ${display}。请统一更新并重启三端（参考更新流程）后重试。`
        };
      }
      if (typeof minRequired === 'number' && Number.isInteger(minRequired) && expectedProtocol < minRequired) {
        return {
          ok: false,
          error: 'protocol_mismatch',
          expectedProtocol,
          minProtocolVersion: minRequired,
          receivedProtocol: received,
          message: `当前 Chrome 扩展协议版本过旧（v${expectedProtocol}），${serviceLabel}要求最低 v${minRequired}${receivedVersion}。请更新并重新加载扩展。`
        };
      }
      return { ok: true };
    }

    function describeNoticeWarnings(health) {
      if (!health || typeof health !== 'object') return null;
      const dataWarnings = Array.isArray(health.dataWarnings) ? health.dataWarnings : [];
      const installWarnings = Array.isArray(health.installWarnings) ? health.installWarnings : [];
      const codes = [...dataWarnings, ...installWarnings].filter(item => typeof item === 'string' && item.trim());
      if (codes.length === 0) return null;
      const dataVersionLabel = health.dataVersion ? `（当前资料版本 ${health.dataVersion}）` : '';
      const lastPullError = health.dataSync && health.dataSync.lastPullError ? `：${health.dataSync.lastPullError}` : '';
      const lines = codes.map(code => {
        switch (code) {
          case 'data_manifest_missing':
            return '资料仓库缺少 data-manifest.json，无法校验最低资料版本。';
          case 'data_pull_failed':
            return `资料仓库最近一次拉取失败${lastPullError}，当前可能在使用旧资料${dataVersionLabel}。`;
          case 'data_stale':
            return `资料仓库可能已过期${dataVersionLabel}，建议拉取最新资料。`;
          case 'glossary_missing':
            return '资料仓库缺少术语本（术语本.json），校对将仅依赖翻译规范与翻译记忆。';
          case 'gateway_install_not_linked':
            return 'DSH 网关不是源码链接安装（疑似复制副本），git pull 后可能不会自动生效，请重新运行 pta-cli setup。';
          default:
            return `运行提醒：${code}${dataVersionLabel}`;
        }
      });
      return {
        text: lines.join('\n'),
        details: lines.join('\n'),
        actions: []
      };
    }

    function updateGatewayNotice(health) {
      gatewayNoticeWarning = describeNoticeWarnings(health);
      if (gatewayNoticeWarning && !stopWarning) {
        showWarning(gatewayNoticeWarning);
      } else if (!gatewayNoticeWarning && !stopWarning) {
        showWarning(null);
      }
    }

    function dataStatusFailure(health) {
      const status = health && health.dataStatus;
      if (!status || status === 'ready') return null;
      const dataVer = health.dataVersion || '未知';
      const minVer = health.minDataVersion || '';
      switch (status) {
        case 'missing_config':
          return { error: 'data_not_configured', message: 'DSH 网关尚未配置独立资料仓库路径，请运行 pta-cli setup 或在网关配置中设置 workspaceRoot。' };
        case 'invalid_path':
          return { error: 'data_path_invalid', message: 'DSH 网关配置的资料仓库路径无效或不可访问，请检查路径后重试。' };
        case 'missing_rules':
          return { error: 'data_rules_missing', message: '资料仓库中缺少必需的 翻译规范.txt，无法执行 DSH 校对。' };
        case 'version_too_old':
          return {
            error: 'data_version_too_old',
            message: `资料仓库版本过旧（当前 ${dataVer}${minVer ? `，最低要求 ${minVer}` : ''}），请先更新资料仓库后重试。`
          };
        default:
          return null;
      }
    }

    function failureActive(signature) {
      return Boolean(lastFailure && lastFailure.signature === signature && now() < lastFailure.until);
    }

    function isTransportFailure(result) {
      return !result || ['unreachable', 'timeout', 'channel_error', 'bridge_unreachable', 'bad_response'].includes(result.error);
    }

    function cancelActive() {
      if (!active) return;
      const old = active;
      active = null;
      if (old.jobId) {
        Promise.resolve(transport('dsh', 'POST', `/v1/jobs/${encodeURIComponent(old.jobId)}/cancel`, {}, 3000)).catch(() => {});
      }
    }

    function resetEntryState() {
      lastSeen = null;
      handled = null;
      lastFailure = null;
      lastDocumentInfo = null;
      showWarning(null);
    }

    function setRetryFailure(signature, retryable) {
      lastFailure = {
        signature,
        until: retryable ? now() + retryDelay : Number.POSITIVE_INFINITY
      };
    }

    function statusForJob(job) {
      const app = job.provider === 'app';
      const hunyuan = job.provider === 'hunyuan';
      switch (job.stage || job.status) {
        case 'youdao_draft': return app ? '有道 APP 翻译中…' : '有道初译中…';
        case 'hunyuan_draft': return '混元（MT3）初译中…';
        case 'dsh_proofreading': return 'DSH 校对中…';
        case 'validating': return '正在校验保护片段…';
        case 'queued': return hunyuan ? '混元（MT3）任务排队中…' : (app ? 'APP 任务排队中…' : 'DSH 任务排队中…');
        default: return '正在等待 DSH 任务结果…';
      }
    }

    function mapDocumentFailure(req, result) {
      const code = result && (typeof result.error === 'string' ? result.error : null) || result?.code || 'unknown_error';
      const message = result && result.message || '';
      const details = result && result.details || {};
      const retry = { kind: 'retry', label: '重试' };
      const choose = { kind: 'select-root', label: '选择译文目录' };
      const openPair = { kind: 'open-pairing', label: '配置本机配对' };
      if (code === 'token_not_configured') {
        bridgeHealthChecked = false;
        setRetryFailure(req.signature, false);
        ui.setStatus('error', '未配置本机配对令牌');
        showWarning({
          text: message || '本机配对令牌尚未配置，请运行 pta-cli setup 或在面板“连接配对”中粘贴配对配置。',
          actions: [openPair, retry]
        });
        return;
      }
      if (code === 'unauthorized') {
        bridgeHealthChecked = false;
        setRetryFailure(req.signature, false);
        ui.setStatus('error', 'VS Code 桥接鉴权失败');
        showWarning({
          text: message || 'VS Code 桥接鉴权失败，本机配对令牌不一致。请重新运行 pta-cli setup 或在面板“连接配对”中更新配对配置。',
          actions: [openPair, retry]
        });
        return;
      }
      if (code === 'protocol_mismatch') {
        bridgeHealthChecked = false;
        setRetryFailure(req.signature, false);
        ui.setStatus('error', 'VS Code 桥接协议版本不匹配');
        showWarning({
          text: message || `VS Code 桥接协议版本不匹配（扩展需要 v${expectedProtocol}）。请更新并重新安装配套 VSIX 与 Chrome 扩展。`,
          actions: [retry]
        });
        return;
      }
      if (isTransportFailure(result)) {
        bridgeHealthChecked = false;
        setRetryFailure(req.signature, true);
        ui.setStatus('error', '未连接 VS Code 桥接', '请确认 VS Code 正在运行并已启用 ParaTranz自动装弹机 2.0 桥接扩展。');
        showWarning({
          text: '无法连接 VS Code。请打开 VS Code 并启用 ParaTranz自动装弹机 2.0 桥接扩展；连接恢复后会自动重试。',
          actions: [retry]
        });
        return;
      }
      if (code === 'workspace_untrusted') {
        setRetryFailure(req.signature, true);
        ui.setStatus('warning', 'VS Code 工作区未受信任，等待授权…');
        showWarning({
          text: 'VS Code 当前工作区尚未受信任。请在 VS Code 中信任此工作区；授权后会自动继续。',
          actions: [retry]
        });
        return;
      }
      if (code === 'root_not_configured') {
        setRetryFailure(req.signature, false);
        ui.setStatus('warning', '尚未选择译文目录');
        showWarning({ text: '尚未在 VS Code 中选择本地译文根目录。', actions: [choose] });
        return;
      }
      if (['root_not_found', 'root_not_directory', 'root_not_readable', 'too_many_files'].includes(code)) {
        setRetryFailure(req.signature, false);
        ui.setStatus('warning', '译文目录不可用');
        showWarning({ text: message || '选择的译文根目录不可用。', actions: [choose] });
        return;
      }
      if (['file_not_found', 'unsupported_filename', 'ambiguous_file', 'invalid_file_path', 'key_not_found',
        'duplicate_key', 'empty_translation', 'cannot_open_file'].includes(code)) {
        setRetryFailure(req.signature, false);
        let text = message || '文档模式查找失败';
        if (code === 'ambiguous_file' && Array.isArray(details.candidates)) {
          text += '\n候选：' + details.candidates.map(item => item.relativePath || item).join('；');
        }
        if (code === 'duplicate_key' && Array.isArray(details.lines)) {
          text += '\n重复行：' + details.lines.join('、');
        }
        ui.setStatus('warning', code === 'key_not_found' ? '目标文件未找到此键' : '文档模式未能填入');
        showWarning({ text, details: text, actions: [retry, choose] });
        return;
      }
      setRetryFailure(req.signature, false);
      ui.setStatus('error', '文档模式失败');
      showWarning({ text: message || `文档模式失败（${code}）`, actions: [retry] });
    }

    function skipAction() {
      return { kind: 'skip-proofread', label: '跳过校对，仅用初稿' };
    }

    function mapGatewayFailure(req, result) {
      const code = result && (typeof result.error === 'string' ? result.error : null) || result?.code || 'unknown_error';
      const message = result && result.message || '';
      const retry = { kind: 'retry', label: '重试' };
      const openPair = { kind: 'open-pairing', label: '配置本机配对' };
      const app = req.provider === 'app';
      const hunyuan = req.provider === 'hunyuan';
      const draftVia = app ? '有道翻译软件取稿仍由 DSH 网关执行' : '有道初译仍由 DSH 网关执行';
      if (code === 'token_not_configured') {
        setRetryFailure(req.signature, false);
        ui.setStatus('error', '未配置本机配对令牌');
        showWarning({
          text: message || '本机配对令牌尚未配置，请运行 pta-cli setup 或在面板“连接配对”中粘贴配对配置。',
          actions: [openPair, retry]
        });
        return;
      }
      if (code === 'unauthorized') {
        setRetryFailure(req.signature, false);
        ui.setStatus('error', 'DSH 网关鉴权失败');
        showWarning({
          text: message || 'DSH 网关鉴权失败，本机配对令牌不一致。请运行 pta-cli setup 或在面板“连接配对”中更新配对配置。',
          actions: [openPair, retry]
        });
        return;
      }
      if (code === 'protocol_mismatch') {
        setRetryFailure(req.signature, false);
        ui.setStatus('error', 'DSH 网关协议版本不匹配');
        showWarning({
          text: message || `DSH 网关协议版本不匹配（扩展需要 v${expectedProtocol}）。请统一更新 DSH 网关与 Chrome 扩展并重启 DSH 后重试。`,
          actions: [retry]
        });
        return;
      }
      if (code === 'data_not_configured' || code === 'data_path_invalid' ||
          code === 'data_rules_missing' || code === 'data_version_too_old') {
        setRetryFailure(req.signature, false);
        const statusByDataCode = {
          data_not_configured: '资料仓库未配置',
          data_path_invalid: '资料仓库路径无效',
          data_rules_missing: '资料仓库缺少翻译规范.txt',
          data_version_too_old: '资料仓库版本过旧'
        };
        ui.setStatus(code === 'data_not_configured' ? 'warning' : 'error', statusByDataCode[code]);
        showWarning({
          text: message || statusByDataCode[code],
          actions: hunyuan || skipProofread ? [retry] : [retry, skipAction()]
        });
        return;
      }
      if (isTransportFailure(result)) {
        setRetryFailure(req.signature, true);
        ui.setStatus('warning', 'DSH 未启动或网关未连接');
        showWarning({
          text: hunyuan
            ? 'DSH 未启动或网关未连接。请启动 DSH，恢复后会自动重试；小模型模式必须经过 DSH 网关与校对，不会直连混元或填入未校对初稿。'
            : (skipProofread
              ? `DSH 未启动或网关未连接。即使已勾选跳过校对，${draftVia}；请启动 DSH，恢复后会自动重试。`
              : 'DSH 未启动或校对网关未连接。请启动 DSH；恢复后会自动重试。也可以主动选择跳过校对，只填入有道初稿并自行校对。'),
          actions: hunyuan ? [retry] : (skipProofread ? [retry] : [retry, skipAction()])
        });
        return;
      }
      if (code === 'credentials_missing') {
        setRetryFailure(req.signature, true);
        const settingsUrl = gatewayStatus && gatewayStatus.settingsUrl;
        ui.setStatus('warning', '尚未配置有道凭据');
        showWarning({
          text: '尚未配置有道智云 appKey 和 appSecret。请打开 DSH 专用凭据设置页填写，保存后会自动重试。',
          actions: settingsUrl ? [{ kind: 'credentials', label: '填写有道凭据' }, retry] : [retry]
        });
        return;
      }
      if (code === 'proofread_unavailable') {
        setRetryFailure(req.signature, true);
        ui.setStatus('warning', 'DSH 校对器不可用');
        showWarning({
          text: message || (hunyuan
            ? 'DSH 当前没有可用的校对模型。小模型模式必须经过 DSH 校对，请检查 DSH 模型配置。'
            : 'DSH 当前没有可用的默认校对模型。请检查 DSH 模型配置，或主动跳过校对。'),
          actions: hunyuan || skipProofread ? [retry] : [retry, skipAction()]
        });
        return;
      }
      if (code === 'proofread_failed') {
        setRetryFailure(req.signature, false);
        ui.setStatus('error', 'DSH 校对失败，本次未填入');
        showWarning({ text: message || 'DSH 校对失败，本次未填入。', actions: hunyuan ? [retry] : [retry, skipAction()] });
        return;
      }
      if (code === 'validation_failed' || code === 'empty_candidate') {
        setRetryFailure(req.signature, false);
        ui.setStatus('error', '保护片段校验未通过，未填入');
        showWarning({ text: message || '结果未通过保护片段校验，未填入。', actions: [retry] });
        return;
      }
      if (code === 'job_not_found') {
        setRetryFailure(req.signature, false);
        ui.setStatus('error', 'DSH 任务已丢失');
        showWarning({ text: '翻译任务已丢失（DSH 可能已重启），本次未填入。', actions: [retry] });
        return;
      }
      if (code.startsWith('hunyuan_')) {
        setRetryFailure(req.signature, false);
        const statusByCode = {
          hunyuan_start_failed: '混元（MT3）启动失败，未填入',
          hunyuan_port_conflict: '混元（MT3）端口被占用，未填入',
          hunyuan_prepare_failed: 'DSH 准备混元提示包失败，未填入',
          hunyuan_bad_result: '混元初稿未通过保护校验，未填入',
          hunyuan_timeout: '混元初译超时，未填入',
          hunyuan_call_failed: '混元初译失败，未填入',
          hunyuan_unavailable: '本机混元（MT3）不可用，未填入'
        };
        ui.setStatus('error', statusByCode[code] || '混元（MT3）初译失败，未填入');
        showWarning({ text: message || '本机混元（MT3）未能完成初译，本次未填入。', actions: [retry] });
        return;
      }
      if (code.startsWith('youdao_app_')) {
        setRetryFailure(req.signature, false);
        ui.setStatus('error', code === 'youdao_app_timeout' ? '有道 APP 翻译超时，未填入' : 'APP 取稿失败，未填入');
        showWarning({ text: message || '有道翻译软件读取失败，本次未填入。', actions: [retry] });
        return;
      }
      if (code.startsWith('youdao_')) {
        setRetryFailure(req.signature, false);
        ui.setStatus('error', '有道初译失败，未填入');
        showWarning({ text: message || '有道初译失败，本次未填入。', actions: [retry, skipAction()] });
        return;
      }
      if (code === 'credential_read_failed' || code === 'credential_write_failed') {
        setRetryFailure(req.signature, false);
        ui.setStatus('error', 'DSH 凭据库访问失败');
        showWarning({ text: message || 'DSH 凭据库访问失败。', actions: [retry] });
        return;
      }
      setRetryFailure(req.signature, false);
      const label = app ? 'APP 模式' : (hunyuan ? '小模型模式' : 'API 模式');
      ui.setStatus('error', `${label}失败，未填入`);
      showWarning({
        text: message || result?.detail || `${label}失败（${code}）`,
        actions: hunyuan ? [retry] : [retry, skipAction()]
      });
    }

    async function startDocument(req) {
      if (!req.entry.filePath) {
        setRetryFailure(req.signature, false);
        ui.setStatus('warning', '网页未显示可识别的文件路径');
        showWarning({ text: '文档模式需要读取网页“文件”路径，但当前页面未找到。', actions: [] });
        return;
      }
      if (!bridgeHealthChecked) {
        ui.setStatus('checking', '正在检查 VS Code 桥接版本与连接…');
        const health = await transport('vscode', 'GET', '/health', undefined, 5000);
        if (active !== req) return;
        if (!health || !health.ok) {
          active = null;
          mapDocumentFailure(req, health || {});
          return;
        }
        const compat = checkProtocolCompatibility(health, 'VS Code 桥接');
        if (!compat.ok) {
          bridgeStatus = health;
          syncUi();
          active = null;
          mapDocumentFailure(req, compat);
          return;
        }
        bridgeStatus = health;
        bridgeHealthChecked = true;
        syncUi();
      }
      ui.setStatus('checking', '正在查找并打开本地译文…');
      const result = await transport('vscode', 'POST', '/v1/resolve-entry', {
        webFilePath: req.entry.filePath,
        key: req.entry.key
      }, 20000);
      if (active !== req) return;
      if (!result || !result.ok) {
        active = null;
        mapDocumentFailure(req, result || {});
        return;
      }
      await deliverCandidate(req, {
        text: result.value,
        source: 'document',
        proofread: true,
        unverified: false,
        autoSaveSafe: true,
        warnings: [],
        document: result.document || {},
        line: result.line
      });
    }

    async function startGateway(req, provider) {
      const app = provider === 'app';
      const hunyuan = provider === 'hunyuan';
      ui.setStatus('checking', hunyuan
        ? '正在连接 DSH 网关并检查混元（MT3）…'
        : (app ? '正在连接 DSH 网关并检查有道翻译软件…' : '正在连接 DSH 网关…'));
      const health = await transport('dsh', 'GET', '/health', undefined, 5000);
      if (active !== req) return;
      if (!health || !health.ok) {
        active = null;
        mapGatewayFailure(req, health || {});
        return;
      }
      gatewayStatus = health;
      const compat = checkProtocolCompatibility(health, 'DSH 网关');
      if (!compat.ok) {
        syncUi();
        active = null;
        mapGatewayFailure(req, compat);
        return;
      }
      updateGatewayNotice(health);
      syncUi();
      if (provider === 'api' && !health.credentialsConfigured) {
        active = null;
        mapGatewayFailure(req, { error: 'credentials_missing', message: '尚未配置有道凭据' });
        return;
      }
      if (!skipProofread && !health.model) {
        active = null;
        mapGatewayFailure(req, { error: 'proofread_unavailable' });
        return;
      }
      if (!skipProofread || hunyuan) {
        const dataErr = dataStatusFailure(health);
        if (dataErr) {
          active = null;
          mapGatewayFailure(req, dataErr);
          return;
        }
      }
      if (app && health.appModeAvailable === false) {
        active = null;
        mapGatewayFailure(req, {
          error: 'youdao_app_unavailable',
          message: '当前 DSH 网关未启用 APP 模式，请更新并重新加载网关后重试。'
        });
        return;
      }
      if (hunyuan && health.hunyuanModeAvailable === false) {
        active = null;
        mapGatewayFailure(req, {
          error: 'hunyuan_unavailable',
          message: '当前 DSH 网关未启用本机混元（MT3），请更新并重新加载网关后重试。'
        });
        return;
      }
      if (hunyuan) {
        ui.setStatus('checking', '正在启动混元（MT3）并等待就绪…');
        const started = await transport('dsh', 'POST', '/v1/hunyuan/start', {}, 125000);
        if (active !== req) return;
        if (!started || !started.ok) {
          active = null;
          mapGatewayFailure(req, started || { error: 'hunyuan_start_failed' });
          return;
        }
      }
      showWarning(null);
      ui.setStatus('checking', hunyuan
        ? '正在提交混元初译任务…'
        : (app ? '正在提交 APP 翻译任务…' : '正在提交有道初译任务…'));
      const jobInput = {
        source: req.entry.source,
        key: req.entry.key,
        filePath: req.entry.filePath,
        project: req.entry.projectId || '',
        skipProofread: hunyuan ? false : skipProofread,
        provider
      };
      if (proofreadTarget) jobInput.proofreadTarget = stripProofreadTarget(proofreadTarget);
      const created = await transport('dsh', 'POST', '/v1/jobs', jobInput, 15000);
      if (active !== req) {
        if (created && created.ok && created.job && created.job.id) {
          Promise.resolve(transport('dsh', 'POST', `/v1/jobs/${encodeURIComponent(created.job.id)}/cancel`, {}, 3000)).catch(() => {});
        }
        return;
      }
      if (!created || !created.ok) {
        active = null;
        mapGatewayFailure(req, created || {});
        return;
      }
      if (!created.job || typeof created.job.id !== 'string') {
        active = null;
        mapGatewayFailure(req, { error: 'bad_response', message: 'DSH 没有返回有效的任务编号' });
        return;
      }
      req.jobId = created.job.id;
      req.provider = provider;
      req.skipProofread = skipProofread;
      await handleJob(req, created.job);
    }

    async function pollJob(req) {
      let result;
      try {
        result = await transport('dsh', 'GET', `/v1/jobs/${encodeURIComponent(req.jobId)}`, undefined, 5000);
      } catch (error) {
        result = { ok: false, error: 'channel_error', detail: String(error && error.message || error) };
      }
      if (active !== req) return;
      if (!result || !result.ok) {
        if (result && result.error === 'job_not_found') {
          active = null;
          mapGatewayFailure(req, result);
          return;
        }
        ui.setStatus('checking', '与 DSH 的连接暂时中断，正在重试任务…');
        showWarning({
          text: `与 DSH 的连接暂时中断，任务编号仍保留，正在自动重试；不会重复提交${req.provider === 'hunyuan' ? '混元' : '有道'}请求。`,
          actions: [{ kind: 'retry', label: '重试' }]
        });
        return;
      }
      if (warningCache) showWarning(null);
      await handleJob(req, result.job);
    }

    async function handleJob(req, job) {
      if (active !== req) return;
      if (!job || typeof job.status !== 'string') {
        active = null;
        mapGatewayFailure(req, { error: 'bad_response', message: 'DSH 返回了无效的任务状态' });
        return;
      }
      if (job.status === 'queued' || job.status === 'drafting' || job.status === 'proofreading' || job.status === 'validating') {
        ui.setStatus('checking', statusForJob(job));
        return;
      }
      if (job.status === 'cancelled') {
        active = null;
        ui.setStatus('checking', '任务已取消');
        return;
      }
      if (job.status === 'failed') {
        active = null;
        mapGatewayFailure(req, job.error || { error: 'translation_failed' });
        return;
      }
      if (job.status !== 'completed' || !job.result || typeof job.result.translation !== 'string' ||
          job.result.translation.trim().length === 0) {
        active = null;
        mapGatewayFailure(req, { error: 'bad_response', message: 'DSH 返回的完成状态缺少译文' });
        return;
      }
      const result = job.result;
      const unverified = result.unverified === true || result.proofread !== true;
      const candidate = {
        text: result.translation,
        source: !unverified ? 'dsh-proofread' : (req.skipProofread ? 'youdao-unverified' : 'dsh-proofread'),
        proofread: !unverified,
        unverified,
        uncertain: result.uncertain === true,
        warnings: Array.isArray(result.warnings) ? result.warnings.filter(item => typeof item === 'string') : [],
        autoSaveSafe: result.autoSaveSafe === true && !unverified && result.uncertain !== true,
        model: result.model || null,
        draftProvider: job.provider === 'app' ? 'app' : (job.provider === 'hunyuan' ? 'hunyuan' : 'api')
      };
      if (unverified && req.skipProofread && !candidate.warnings.some(item => item.includes('尚未经过 DSH 校对'))) {
        candidate.warnings.push(UNVERIFIED_WARNING);
      }
      await deliverCandidate(req, candidate);
    }

    function describeFilled(candidate, entry) {
      if (candidate.source === 'document') {
        const doc = candidate.document || {};
        const dirty = doc.isDirty ? '（未保存）' : '';
        return {
          state: 'success',
          text: `已填入第 ${candidate.line} 行 · ${doc.fileName || '本地译文'}${dirty}`,
          tooltip: `已从 VS Code 目标文档缓冲区填入 ${entry.key}，读取自 ${doc.fileName || '本地译文'} 第 ${candidate.line} 行${dirty ? '（包含尚未保存的修改）' : ''}。\n只填入了网页草稿，没有保存本地文件。请检查后手动保存。`
        };
      }
      if (candidate.source === 'youdao-unverified') {
        return {
          state: 'warning',
          text: '已填入有道初稿 · 未校对，请人工校对',
          tooltip: '已填入有道机器初稿，尚未经过 DSH 校对。此路径禁止自动保存；请按现有翻译规范和参考资料人工校对后再保存。\n' + candidate.warnings.join('\n')
        };
      }
      if (candidate.warnings.length > 0 || candidate.uncertain) {
        const fromHunyuan = candidate.draftProvider === 'hunyuan';
        return {
          state: 'warning',
          text: fromHunyuan ? '已填入带提醒的混元初稿 DSH 校稿，请人工确认' : '已填入带提醒的 DSH 校稿，请人工确认',
          tooltip: (fromHunyuan ? '混元（MT3）初稿已经 DSH 校对，' : 'DSH 已校对，') +
            '但存在需要人工确认的提示，因此不会自动保存。\n' + candidate.warnings.join('\n')
        };
      }
      const model = candidate.model || {};
      const modelLabel = model.name || model.model || '';
      const effortLabel = model.reasoningEffort ? ` · 思考 ${model.reasoningEffort}` : '';
      const fromHunyuan = candidate.draftProvider === 'hunyuan';
      return {
        state: 'success',
        text: (fromHunyuan ? '已填入混元初稿经 DSH 校稿' : '已填入 DSH 校对译稿') +
          (modelLabel ? ` · ${modelLabel}${effortLabel}` : ''),
        tooltip: (fromHunyuan
          ? '已填入由混元（MT3）初译、经 DSH 校对并通过保护片段校验的译稿。'
          : '已填入经 DSH 校对并通过保护片段校验的译稿。') + '请检查后决定是否保存。' +
          (candidate.warnings.length ? '\n' + candidate.warnings.join('\n') : '')
      };
    }

    function currentStillMatches(req, candidate, textarea) {
      if (!enabled || !mode) return false;
      const fresh = page.readCurrentEntry();
      if (!fresh || page.signatureOf(fresh) !== req.signature) return false;
      if (fresh.textarea !== textarea || !textarea.isConnected || textarea.disabled || textarea.readOnly) return false;
      return textarea.value === candidate.text;
    }

    async function deliverCandidate(req, candidate) {
      if (active !== req) return;
      const fresh = page.readCurrentEntry();
      if (!fresh || page.signatureOf(fresh) !== req.signature) {
        active = null;
        return;
      }
      const textarea = fresh.textarea;
      if (textarea.disabled || textarea.readOnly) {
        active = null;
        ui.setStatus('checking', '当前词条不可编辑，已跳过');
        return;
      }
      if ((textarea.value || '').trim().length > 0) {
        active = null;
        handled = { signature: req.signature, textarea, value: textarea.value };
        ui.setStatus('already', '译文框已有内容，未改动');
        return;
      }
      const outcome = page.applyTranslation(textarea, candidate.text);
      active = null;
      if (outcome === 'filled') {
        handled = { signature: req.signature, textarea, value: candidate.text, autoSaveAttempted: false };
        lastFailure = null;
        const presentation = describeFilled(candidate, req.entry);
        ui.setStatus(presentation.state, presentation.text, presentation.tooltip);
        showWarning(null);
        if (autoSave && candidate.autoSaveSafe === true && candidate.unverified !== true && candidate.proofread === true) {
          handled.autoSaveAttempted = true;
          await autoSaveAfterFill(req, candidate, textarea);
        }
      } else if (outcome === 'changed') {
        handled = { signature: req.signature, textarea, value: textarea.value };
        ui.setStatus('already', '译文框已有内容，未改动');
      } else if (outcome === 'unavailable') {
        ui.setStatus('checking', '当前词条不可编辑，已跳过');
      } else {
        setRetryFailure(req.signature, false);
        ui.setStatus('error', '填入失败：译文框状态已变化');
        showWarning({ text: '填入失败：译文框状态已变化，请重试或手动填入。', actions: [{ kind: 'retry', label: '重试' }] });
      }
    }

    async function autoSaveAfterFill(req, candidate, textarea) {
      if (!autoSave || !candidate.autoSaveSafe || candidate.unverified || candidate.proofread !== true) return;
      if (!currentStillMatches(req, candidate, textarea)) {
        ui.setStatus('warning', '自动保存前词条或译文已变化，已停止');
        return;
      }
      const fresh = page.readCurrentEntry();
      const button = page.findSaveButton(fresh.root, fresh.root.ownerDocument);
      if (!button) {
        ui.setStatus('warning', '已填入，但未找到当前词条的保存按钮');
        showWarning({ text: '已填入译稿，但未找到当前词条的 ParaTranz“保存”按钮；自动保存已停止，请手动保存。', actions: [] });
        return;
      }
      ui.setStatus('checking', '已填入，正在自动保存 ParaTranz 词条…');
      let outcome;
      try {
        outcome = await page.clickAndAwaitSave(button, { timeoutMs: autoSaveTimeout });
      } catch (error) {
        outcome = { outcome: 'failed', detail: String(error && error.message || error) };
      }
      if (!currentStillMatches(req, candidate, textarea)) {
        ui.setStatus('warning', '自动保存期间词条或译文发生变化，请检查网页保存结果');
        showWarning({ text: '自动保存确认期间词条、译文或开关发生变化；已停止后续操作，请手动检查 ParaTranz 是否已保存。', actions: [] });
        return;
      }
      if (outcome && outcome.outcome === 'confirmed') {
        handled.saved = true;
        ui.setStatus('success', '已填入并自动保存 ParaTranz 词条', '页面显示保存成功。自动保存只点击了一次；不会提交审核或修改已确认翻译记忆。');
        return;
      }
      if (outcome && outcome.outcome === 'failed') {
        ui.setStatus('error', '自动保存失败，请手动保存');
        showWarning({ text: `自动保存失败：${outcome.detail || '页面报告失败'}。已停止自动保存，请检查网页后手动保存。`, actions: [] });
        return;
      }
      ui.setStatus('warning', '已点击一次保存，但未能确认结果，请手动检查');
      showWarning({ text: '已点击一次 ParaTranz 的保存按钮，但没有观察到明确的保存成功提示。已停止自动保存，不会重复点击；请手动确认网页是否已保存。', actions: [] });
    }

    async function tick() {
      if (!initialized || !enabled || !mode || modeTransition) return;
      const entry = page.readCurrentEntry();
      if (!entry) {
        if (lastSeen !== null || handled) {
          lastSeen = null;
          handled = null;
          lastFailure = null;
          showWarning(null);
        }
        if (active) cancelActive();
        ui.setStatus('checking', '等待词条编辑器…');
        return;
      }
      const signature = page.signatureOf(entry);
      if (signature !== lastSeen) {
        lastSeen = signature;
        handled = null;
        lastFailure = null;
        lastDocumentInfo = null;
        showWarning(null);
        if (active && active.signature !== signature) cancelActive();
      }
      if (active) {
        if (active.signature !== signature) {
          cancelActive();
        } else if (active.jobId) {
          await pollJob(active);
        }
        return;
      }
      const textarea = entry.textarea;
      if (handled && handled.signature === signature) {
        const currentValue = textarea.value || '';
        if (currentValue.trim().length === 0) {
          ui.setStatus('checking', '已清空，不再自动回填；切换词条或重开开关可重试');
        } else if (handled.value !== null && currentValue !== handled.value) {
          ui.setStatus('already', '已手动修改，不再自动覆盖');
        }
        return;
      }
      if (textarea.disabled || textarea.readOnly) {
        ui.setStatus('checking', '当前词条不可编辑，已跳过');
        return;
      }
      if ((textarea.value || '').trim().length > 0) {
        handled = { signature, textarea, value: textarea.value };
        ui.setStatus('already', '译文框已有内容，未改动');
        return;
      }
      if (!entry.key) {
        if (!failureActive(signature)) setRetryFailure(signature, false);
        ui.setStatus('warning', '网页未显示可识别的键名');
        showWarning({ text: '无法从当前页面读取“键名”，本次未填入。', actions: [{ kind: 'retry', label: '重试' }] });
        return;
      }
      if (isGatewayMode(mode) && !entry.source) {
        setRetryFailure(signature, false);
        ui.setStatus('warning', '网页未显示可识别的原文');
        showWarning({ text: `${LABELS[mode] || '网关模式'}需要读取网页原文，但当前页面适配器没有读到；不会猜测原文。请重试或切换文档模式。`, actions: [{ kind: 'retry', label: '重试' }] });
        return;
      }
      if (failureActive(signature)) return;

      const req = {
        signature,
        entry,
        jobId: null,
        provider: mode === 'app' ? 'app' : (mode === 'small' ? 'hunyuan' : 'api'),
        skipProofread: isGatewayMode(mode) ? skipProofread : false
      };
      active = req;
      if (mode === 'document') await startDocument(req);
      else await startGateway(req, req.provider);
    }

    function selectMode(next) {
      mode = next;
      skipProofread = false;
      bridgeHealthChecked = false;
      resetEntryState();
      cancelActive();
      syncUi();
      persistSession();
      if (!enabled) {
        ui.setStatus('off', '已关闭');
        return;
      }
      ui.setStatus('checking', '已选择模式，正在等待词条编辑器…');
      tick();
      return true;
    }

    async function confirm(options) {
      try {
        return Boolean(await confirmAction(options));
      } catch {
        return false;
      }
    }

    async function enterSmallMode() {
      const confirmed = await confirm({
        kind: 'start-hunyuan',
        title: '开始运行混元（MT3）？',
        message: '将使用本机混元（MT3）为当前词条生成初稿，再由 DSH 校对；只有通过最终校验的译文才会填入空译文框。',
        details: [
          '若混元尚未运行，会先在后台加载本地模型；首次加载需要一些时间。',
          '混元只出初稿，本模式必须经过 DSH 校对，不能跳过。',
          '确认后，本次小模型模式内的后续词条会自动处理；页面刷新或重新选择小模型模式时需要再次确认。',
          '切换到其他模式时会再次确认，并停止混元以释放显存。'
        ],
        confirmLabel: '确认并开始',
        cancelLabel: '取消'
      });
      if (!confirmed || modeTransition) return false;
      return selectMode('small');
    }

    async function stopHunyuanForModeChange(nextMode = '') {
      const targetLabel = nextMode ? LABELS[nextMode] || nextMode : '';
      const confirmed = await confirm({
        kind: 'stop-hunyuan',
        title: '切换模式并停止混元（MT3）？',
        message: targetLabel
          ? `切换到${targetLabel}会停止本机混元（MT3）并释放显存，当前未完成的混元任务将被取消。`
          : '离开小模型模式会停止本机混元（MT3）并释放显存，当前未完成的混元任务将被取消。',
        details: [
          '确认后会关闭本机混元模型；即使当前没有正在翻译的任务，也会释放它占用的显存。',
          '取消则留在小模型模式，混元模型和当前任务保持原状。',
          ...(targetLabel ? [] : ['确认后返回模式选择页，不会自动进入其他模式。'])
        ],
        confirmLabel: '停止混元并切换',
        cancelLabel: '留在此模式'
      });
      if (!confirmed || mode !== 'small') return false;
      modeTransition = true;
      cancelActive();
      resetEntryState();
      ui.setStatus('checking', '正在停止混元（MT3）并释放显存…');
      let result;
      try {
        result = await transport('dsh', 'POST', '/v1/hunyuan/stop', {}, 30000);
      } catch (error) {
        result = { ok: false, error: 'channel_error', detail: String(error && error.message || error) };
      }
      mode = null;
      skipProofread = false;
      resetEntryState();
      syncUi();
      persistSession();
      modeTransition = false;
      if (!result || !result.ok) {
        const detail = result && (result.message || result.detail) || 'DSH 网关未确认停止结果';
        ui.setStatus('warning', '已离开小模型模式，但混元可能仍在运行');
        stopWarning = {
          text: `未能确认混元（MT3）已停止，显存可能尚未释放：${detail}。请检查 DSH 网关，必要时手动停止本机混元服务进程（Windows 下可运行混元目录中的 stop_server.cmd）。`,
          actions: [{ kind: 'retry-stop-hunyuan', label: '重试停止混元' }]
        };
        warningCache = '';
        showWarning(stopWarning);
      } else if (!enabled) {
        stopWarning = null;
        showWarning(null);
        ui.setStatus('off', '已关闭');
      } else {
        stopWarning = null;
        showWarning(null);
        ui.setStatus('checking', '已停止混元并释放显存，请选择翻译模式');
      }
      return true;
    }

    async function retryStopHunyuan() {
      if (!stopWarning) return false;
      ui.setStatus('checking', '正在重试停止混元（MT3）并释放显存…');
      let result;
      try {
        result = await transport('dsh', 'POST', '/v1/hunyuan/stop', {}, 30000);
      } catch (error) {
        result = { ok: false, error: 'channel_error', detail: String(error && error.message || error) };
      }
      if (result && result.ok) {
        stopWarning = null;
        showWarning(null);
        if (!mode) ui.setStatus(enabled ? 'checking' : 'off', enabled ? '已停止混元并释放显存，请选择翻译模式' : '已关闭');
        return true;
      }
      const detail = result && (result.message || result.detail) || 'DSH 网关未确认停止结果';
      stopWarning = {
        text: `未能确认混元（MT3）已停止，显存可能尚未释放：${detail}。请检查 DSH 网关，必要时手动停止本机混元服务进程（Windows 下可运行混元目录中的 stop_server.cmd）。`,
        actions: [{ kind: 'retry-stop-hunyuan', label: '重试停止混元' }]
      };
      warningCache = '';
      showWarning(stopWarning);
      if (!mode) ui.setStatus('warning', '混元可能仍在运行，显存可能尚未释放');
      return false;
    }

    function switchAwayFromSmall() {
      if (switchingFromSmall) return switchingFromSmall;
      switchingFromSmall = (async () => {
        try {
          return await stopHunyuanForModeChange();
        } finally {
          switchingFromSmall = null;
        }
      })();
      return switchingFromSmall;
    }

    function chooseMode(next) {
      if (!MODES.includes(next)) return false;
      if (next === 'small') return enterSmallMode();
      if (mode === 'small') {
        return (async () => {
          const switched = await switchAwayFromSmall();
          return switched ? selectMode(next) : false;
        })();
      }
      return selectMode(next);
    }

    function switchMode() {
      if (mode === 'small') return switchAwayFromSmall();
      mode = null;
      skipProofread = false;
      resetEntryState();
      cancelActive();
      syncUi();
      persistSession();
      ui.setStatus(enabled ? 'checking' : 'off', enabled ? '请选择翻译模式' : '已关闭');
      return true;
    }

    function toggleEnabled(next) {
      enabled = Boolean(next);
      storage.setLocal({ enabled }).catch(() => {});
      syncUi();
      resetEntryState();
      cancelActive();
      if (!enabled) {
        ui.setStatus('off', '已关闭');
        return;
      }
      ui.setStatus(mode ? 'checking' : 'off', mode ? '已开启，正在查找…' : '请选择翻译模式');
      if (mode) tick();
    }

    function setAutoSave(next) {
      autoSave = Boolean(next);
      storage.setLocal({ autoSave }).catch(() => {});
      syncUi();
    }

    function setTheme(next) {
      theme = next === 'light' ? 'light' : 'dark';
      storage.setLocal({ theme }).catch(() => {});
      syncUi();
    }

    function toggleTheme() {
      setTheme(theme === 'light' ? 'dark' : 'light');
    }

    function persistProofreadTarget() {
      return storage.setLocal({ proofreadTarget }).catch(() => {});
    }

    function findProofreadModel(target) {
      if (!target || !proofreadOptions || !Array.isArray(proofreadOptions.models)) return null;
      return proofreadOptions.models.find(model =>
        model.provider === target.provider && model.model === target.model) || null;
    }

    function commitProofreadChoice(model, effortId) {
      const effort = model.efforts.some(item => item.id === effortId) ? effortId : '';
      const next = {
        provider: model.provider,
        model: model.model,
        ...(model.name ? { name: model.name } : {}),
        ...(effort ? { reasoningEffort: effort } : {})
      };
      proofreadTarget = proofreadOptions && sameProofreadTarget(proofreadOptions.default, next) ? null : next;
      persistProofreadTarget();
      syncUi();
    }

    async function refreshProofreadOptions() {
      if (proofreadOptionsPromise) return proofreadOptionsPromise;
      proofreadCatalogStatus = 'loading';
      syncUi();
      proofreadOptionsPromise = (async () => {
        let result;
        try {
          result = await transport('dsh', 'GET', '/v1/proofread-options', undefined, 6000);
        } catch (error) {
          result = { ok: false, error: 'channel_error', detail: String(error && error.message || error) };
        }
        if (!result || !result.ok || !result.default ||
            typeof result.default.provider !== 'string' || typeof result.default.model !== 'string' ||
            !Array.isArray(result.models) || result.models.length === 0) {
          proofreadCatalogStatus = 'error';
          syncUi();
          return result;
        }
        proofreadOptions = {
          default: sanitizeProofreadTarget(result.default),
          models: result.models.filter(model =>
            model && typeof model.provider === 'string' && typeof model.model === 'string' &&
            Array.isArray(model.efforts) && model.efforts.every(item => item && typeof item.id === 'string'))
        };
        if (proofreadTarget) {
          const selectedModel = findProofreadModel(proofreadTarget);
          const selectedEffort = proofreadTarget.reasoningEffort || selectedModel?.defaultEffort || '';
          if (!selectedModel || (selectedEffort && !selectedModel.efforts.some(item => item.id === selectedEffort))) {
            proofreadTarget = null;
            persistProofreadTarget();
          } else {
            const normalized = {
              provider: selectedModel.provider,
              model: selectedModel.model,
              ...(selectedModel.name ? { name: selectedModel.name } : {}),
              ...(selectedEffort ? { reasoningEffort: selectedEffort } : {})
            };
            proofreadTarget = sameProofreadTarget(proofreadOptions.default, normalized) ? null : normalized;
          }
        }
        proofreadCatalogStatus = 'ready';
        syncUi();
        return result;
      })();
      try {
        return await proofreadOptionsPromise;
      } finally {
        proofreadOptionsPromise = null;
      }
    }

    function setProofreadModel(modelId) {
      if (!proofreadOptions) return;
      const model = proofreadOptions.models.find(item => item.model === modelId);
      if (!model) return;
      const isDefaultModel = proofreadOptions.default.provider === model.provider &&
        proofreadOptions.default.model === model.model;
      const preferredEffort = isDefaultModel
        ? (proofreadOptions.default.reasoningEffort || model.defaultEffort || '')
        : (model.defaultEffort || '');
      const effort = model.efforts.some(item => item.id === preferredEffort)
        ? preferredEffort
        : (model.efforts[0]?.id || '');
      commitProofreadChoice(model, effort);
    }

    function setProofreadEffort(effortId) {
      if (!proofreadOptions) return;
      const current = proofreadTarget || proofreadOptions.default;
      const model = findProofreadModel(current);
      if (!model || !model.efforts.some(item => item.id === effortId)) return;
      commitProofreadChoice(model, effortId);
    }

    function setSkipProofread(next) {
      if (!isGatewayMode(mode)) return;
      skipProofread = mode === 'small' ? false : Boolean(next);
      persistSession();
      syncUi();
      resetEntryState();
      cancelActive();
      if (enabled) {
        ui.setStatus('checking', '已切换校对方式，正在准备…');
        tick();
      }
    }

    function manualRetry() {
      lastFailure = null;
      bridgeHealthChecked = false;
      showWarning(null);
      if (!enabled || !mode) return;
      if (active) {
        cancelActive();
      }
      tick();
    }

    function selectRoot() {
      if (!enabled || mode !== 'document') return;
      ui.openDirectoryBrowser?.();
    }

    async function chooseDirectory(directoryPath) {
      if (mode !== 'document') {
        return { ok: false, error: 'invalid_mode', message: '目录选择只用于文档模式' };
      }
      const result = await transport('vscode', 'POST', '/v1/root/set', { path: directoryPath }, 30000);
      if (result && result.ok) {
        lastFailure = null;
        showWarning(null);
        ui.setStatus(enabled ? 'checking' : 'off', enabled
          ? `已选择译文目录：${result.rootName || directoryPath}，正在查找…`
          : '已关闭');
        if (enabled) tick();
      }
      return result;
    }

    async function openCredentials() {
      let url = gatewayStatus && gatewayStatus.settingsUrl;
      if (!url) {
        const health = await transport('dsh', 'GET', '/health', undefined, 5000);
        if (health && health.ok) {
          gatewayStatus = health;
          url = health.settingsUrl;
        }
      }
      if (!url) {
        showWarning({
          text: '无法打开凭据设置页：DSH 网关未运行或没有返回设置链接。请先启动 DSH 后点击“重试”。',
          actions: [{ kind: 'retry', label: '重试' }]
        });
        return;
      }
      const opened = await openSettings(url);
      if (!opened || !opened.ok) {
        showWarning({
          text: '无法打开凭据设置页，请确认浏览器允许扩展打开本地设置链接，或重试启动 DSH。',
          actions: [{ kind: 'credentials', label: '再次打开设置' }, { kind: 'retry', label: '重试' }]
        });
      }
    }

    async function refreshPairingInfo() {
      pairingStatus = 'loading';
      syncUi();
      let result;
      try {
        result = await pairing.getLocalConfig();
      } catch (error) {
        result = { ok: false, message: String(error && error.message || error) };
      }
      if (result && result.ok) {
        pairingInfo = result;
        pairingStatus = 'ready';
      } else {
        pairingStatus = 'error';
        pairingMessage = result && result.message || '无法读取本机配对状态';
      }
      syncUi();
      return result;
    }

    async function checkConnections() {
      const [bridgeRes, gatewayRes] = await Promise.all([
        Promise.resolve(transport('vscode', 'GET', '/health', undefined, 5000)).catch(error => ({ ok: false, error: 'channel_error', detail: String(error && error.message || error) })),
        Promise.resolve(transport('dsh', 'GET', '/health', undefined, 5000)).catch(error => ({ ok: false, error: 'channel_error', detail: String(error && error.message || error) }))
      ]);
      bridgeStatus = bridgeRes || { ok: false, error: 'unreachable' };
      bridgeHealthChecked = Boolean(bridgeRes && bridgeRes.ok && checkProtocolCompatibility(bridgeRes, 'VS Code 桥接').ok);
      gatewayStatus = gatewayRes || { ok: false, error: 'unreachable' };
      if (gatewayRes && gatewayRes.ok) {
        updateGatewayNotice(gatewayRes);
      } else {
        gatewayNoticeWarning = null;
      }
      syncUi();
      return { bridge: bridgeStatus, gateway: gatewayStatus };
    }

    async function savePairingConfig(payload) {
      pairingStatus = 'loading';
      pairingMessage = '正在保存配对配置…';
      syncUi();
      let result;
      try {
        result = await pairing.setLocalConfig(payload);
      } catch (error) {
        result = { ok: false, error: 'config_write_failed', message: String(error && error.message || error) };
      }
      if (!result || !result.ok) {
        pairingStatus = 'error';
        pairingMessage = result && result.message || '保存配对配置失败';
        syncUi();
        return result;
      }
      pairingInfo = result;
      pairingStatus = 'ready';
      pairingMessage = '配对配置已保存，正在检测连接…';
      bridgeHealthChecked = false;
      lastFailure = null;
      showWarning(null);
      syncUi();
      const health = await checkConnections();
      const bridgeOk = Boolean(health.bridge && health.bridge.ok);
      const gatewayOk = Boolean(health.gateway && health.gateway.ok);
      pairingMessage = `已保存 · 桥接：${bridgeOk ? '已连接' : '未连接'} · 网关：${gatewayOk ? '已连接' : '未连接'}`;
      syncUi();
      if (enabled && mode) tick();
      return result;
    }

    async function clearPairingConfig() {
      pairingStatus = 'loading';
      pairingMessage = '正在清除面板保存的配对配置…';
      syncUi();
      let result;
      try {
        result = await pairing.clearLocalConfig();
      } catch (error) {
        result = { ok: false, error: 'config_clear_failed', message: String(error && error.message || error) };
      }
      if (!result || !result.ok) {
        pairingStatus = 'error';
        pairingMessage = result && result.message || '清除配对配置失败';
        syncUi();
        return result;
      }
      pairingInfo = result;
      pairingStatus = 'ready';
      pairingMessage = '已清除面板覆盖，将回退到 config.local.js（如有）。';
      bridgeHealthChecked = false;
      bridgeStatus = null;
      gatewayStatus = null;
      gatewayNoticeWarning = null;
      syncUi();
      return result;
    }

    function openPairing() {
      ui.openPairingPanel?.();
      void refreshPairingInfo();
    }

    function handleAction(kind) {
      if (kind === 'retry') manualRetry();
      else if (kind === 'select-root') selectRoot();
      else if (kind === 'credentials') openCredentials();
      else if (kind === 'skip-proofread') setSkipProofread(true);
      else if (kind === 'retry-stop-hunyuan') retryStopHunyuan();
      else if (kind === 'open-pairing') openPairing();
    }

    async function init() {
      let local = {};
      let session = {};
      try { local = await storage.getLocal({ enabled: true, autoSave: false, theme: 'dark', proofreadTarget: null }); } catch {}
      try { session = await storage.getSession({ mode: null, skipProofread: false }); } catch {}
      enabled = local.enabled !== false;
      autoSave = local.autoSave === true;
      theme = local.theme === 'light' ? 'light' : 'dark';
      proofreadTarget = sanitizeProofreadTarget(local.proofreadTarget);
      const persistedSmall = session.mode === 'small';
      mode = MODES.includes(session.mode) && !persistedSmall ? session.mode : null;
      skipProofread = isGatewayMode(mode) && session.skipProofread === true;
      if (persistedSmall) await persistSession();
      initialized = true;
      syncUi();
      if (persistedSmall) {
        // A page reload/end never inherits the previous confirmation. Stop any
        // model left over from that small-mode session before offering modes.
        ui.setStatus('checking', '正在清理上次小模型会话并释放显存…');
        let cleanup;
        try {
          cleanup = await transport('dsh', 'POST', '/v1/hunyuan/stop', {}, 30000);
        } catch (error) {
          cleanup = { ok: false, error: 'channel_error', detail: String(error && error.message || error) };
        }
        if (!cleanup || !cleanup.ok) {
          const detail = cleanup && (cleanup.message || cleanup.detail) || 'DSH 网关未确认停止结果';
          ui.setStatus('warning', '上次小模型会话已结束，但混元可能仍在运行');
          showWarning({
            text: `页面刷新后旧的运行确认已失效，但未能确认混元（MT3）已停止，显存可能尚未释放：${detail}。请检查 DSH 网关，必要时手动停止本机混元服务进程（Windows 下可运行混元目录中的 stop_server.cmd）。`,
            actions: []
          });
          return;
        }
      }
      if (!mode) {
        ui.setStatus('off', persistedSmall ? '已停止上次的混元并释放显存，请选择翻译模式' : '请选择翻译模式');
        return;
      }
      if (!enabled) {
        ui.setStatus('off', '已关闭');
        return;
      }
      ui.setStatus('checking', '已开启，正在查找…');
      tick();
    }

    return {
      init, tick, chooseMode, switchMode, toggleEnabled, setAutoSave, setTheme, toggleTheme,
      refreshProofreadOptions, setProofreadModel, setProofreadEffort, setSkipProofread,
      refreshPairingInfo, savePairingConfig, clearPairingConfig, checkConnections, openPairing,
      manualRetry, selectRoot, chooseDirectory, openCredentials, handleAction,
      getState() {
        return {
          initialized, enabled, mode, autoSave, skipProofread, theme,
          proofreadTarget, proofreadOptions, proofreadCatalogStatus,
          active, handled, lastFailure, bridgeStatus, gatewayStatus, gatewayNoticeWarning,
          pairingInfo, pairingStatus, pairingMessage, stopWarning
        };
      }
    };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { createController, MODES, GATEWAY_MODES, LABELS };
  if (root) {
    root.PTA2 = root.PTA2 || {};
    root.PTA2.controller = { createController };
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
