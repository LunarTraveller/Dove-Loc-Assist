(function bootstrapContent() {
  'use strict';
  const CHANNEL = 'paratranz-autofill-2';

  async function send(message) {
    try {
      const response = await chrome.runtime.sendMessage({ channel: CHANNEL, ...message });
      return response || { ok: false, error: 'channel_error' };
    } catch (error) {
      return { ok: false, error: 'channel_error', detail: String(error && error.message || error) };
    }
  }

  function transport(target, method, path, body, timeoutMs) {
    return send({ type: 'request', target, method, path, body, timeoutMs });
  }

  function openSettings(url) {
    return send({ type: 'open-settings', url });
  }

  const pairing = {
    getLocalConfig: () => send({ type: 'get-local-config' }),
    setLocalConfig: payload => send({ type: 'set-local-config', payload }),
    clearLocalConfig: () => send({ type: 'clear-local-config' })
  };

  const storage = {
    getLocal: defaults => chrome.storage.local.get(defaults),
    setLocal: values => chrome.storage.local.set(values),
    getSession: defaults => send({ type: 'session-get', defaults }),
    setSession: values => send({ type: 'session-set', values })
  };

  const page = globalThis.PTA2.page;
  let controller;
  const ui = globalThis.PTA2.panel.createPanel({
    onChooseMode: mode => controller?.chooseMode(mode),
    onSwitchMode: () => controller?.switchMode(),
    onToggle: enabled => controller?.toggleEnabled(enabled),
    onAutoSave: enabled => controller?.setAutoSave(enabled),
    onSkipProofread: enabled => controller?.setSkipProofread(enabled),
    onToggleTheme: () => controller?.toggleTheme(),
    onLoadProofreadOptions: () => controller?.refreshProofreadOptions(),
    onProofreadModelChange: model => controller?.setProofreadModel(model),
    onProofreadEffortChange: effort => controller?.setProofreadEffort(effort),
    onLoadPairing: () => controller?.refreshPairingInfo(),
    onSavePairing: payload => controller?.savePairingConfig(payload),
    onClearPairing: () => controller?.clearPairingConfig(),
    onCheckVersions: () => controller?.checkConnections(),
    onAction: kind => controller?.handleAction(kind),
    onListDirectory: directoryPath => transport('vscode', 'POST', '/v1/fs/list', { path: directoryPath || '' }, 15000),
    onChooseDirectory: directoryPath => controller?.chooseDirectory(directoryPath)
  });
  if (!ui) return;

  controller = globalThis.PTA2.controller.createController({
    page,
    ui,
    transport,
    storage,
    pairing,
    openSettings,
    config: globalThis.PTA2.config
  });

  controller.init().catch(error => {
    ui.setStatus('error', '初始化失败：' + (error && error.message || error));
  });
  window.setInterval(() => {
    Promise.resolve(controller.tick()).catch(() => {});
  }, 300);
})();
