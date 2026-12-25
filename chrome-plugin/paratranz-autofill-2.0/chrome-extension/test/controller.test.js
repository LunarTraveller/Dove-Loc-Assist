'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createController } = require('../src/controller');

const SOURCE = 'Enact the §Y Space Exploration Program §! decision on your capital.';
const DRAFT = '在首都颁布§Y太空探索计划§!决议。';
const PROOF = '§Y太空探索计划§!决议已在首都颁布。';

async function settle() {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
  await new Promise(resolve => setImmediate(resolve));
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

function makeWorld(options = {}) {
  const textarea = { value: options.value || '', disabled: false, readOnly: false, isConnected: true };
  const entry = { root: { ownerDocument: {} }, textarea, key: 'k:0', source: SOURCE, filePath: '集中汉化/Ad Astra Origins/adastra_l_english.yml', projectId: '967' };
  const calls = { transport: [], statuses: [], warnings: [], sessions: [], saveCalls: 0, applied: [], openedSettings: [], confirmations: [], pairingOpened: 0 };
  let clock = 10000;
  let currentEntry = entry;
  let saveOutcome = options.saveOutcome || { outcome: 'confirmed', detail: '页面显示保存成功' };
  const transportImpl = options.transport || (async () => ({ ok: false, error: 'unscripted' }));
  const transport = async (...args) => {
    calls.transport.push(args);
    return transportImpl(...args, calls);
  };
  const pairing = options.pairing || {
    async getLocalConfig() { return { ok: true, version: '2.1.0', protocolVersion: 2, vscode: { base: 'http://127.0.0.1:17654', configured: true, source: 'file' }, dsh: { base: 'http://127.0.0.1:17655', configured: true, source: 'file' } }; },
    async setLocalConfig() { return { ok: true, version: '2.1.0', protocolVersion: 2, hasStorageOverride: true, vscode: { base: 'http://127.0.0.1:17654', configured: true, source: 'storage' }, dsh: { base: 'http://127.0.0.1:17655', configured: true, source: 'storage' } }; },
    async clearLocalConfig() { return { ok: true, version: '2.1.0', protocolVersion: 2, hasStorageOverride: false, vscode: { base: 'http://127.0.0.1:17654', configured: false, source: 'none' }, dsh: { base: 'http://127.0.0.1:17655', configured: false, source: 'none' } }; }
  };
  const page = {
    readCurrentEntry: () => currentEntry,
    signatureOf: value => [value.key, value.filePath, value.source].join('\u001f'),
    applyTranslation(ta, value) {
      calls.applied.push(value);
      if (!ta.isConnected || ta.disabled || ta.readOnly) return 'unavailable';
      if ((ta.value || '').trim().length > 0) return 'changed';
      ta.value = value;
      return 'filled';
    },
    findSaveButton: () => ({ click() {} }),
    async clickAndAwaitSave(button, optionsArg) {
      calls.saveCalls += 1;
      if (options.clickAndAwaitSave) return options.clickAndAwaitSave({ textarea, calls, options: optionsArg });
      return saveOutcome;
    }
  };
  const ui = {
    session: null,
    status: null,
    warning: null,
    browserOpened: 0,
    setSession(next) { this.session = { ...next }; calls.sessions.push({ ...next }); },
    setStatus(state, text, tooltip = text) { this.status = { state, text, tooltip }; calls.statuses.push({ state, text, tooltip }); },
    setWarning(next) { this.warning = next; calls.warnings.push(next); },
    openDirectoryBrowser() { this.browserOpened += 1; calls.browserOpened += 1; },
    openPairingPanel() { calls.pairingOpened += 1; },
    async confirmAction(next) {
      calls.confirmations.push(next);
      if (options.confirmAction) return options.confirmAction(next, calls);
      return options.confirmDefault !== false;
    }
  };
  const local = { enabled: true, autoSave: false, ...(options.local || {}) };
  const session = { mode: options.mode === undefined ? 'document' : options.mode, skipProofread: false, ...(options.session || {}) };
  const storage = {
    async getLocal(defaults) { return { ...defaults, ...local }; },
    async setLocal(values) { Object.assign(local, values); },
    async getSession(defaults) { return { ...defaults, ...session }; },
    async setSession(values) { Object.assign(session, values); }
  };
  const controller = createController({
    page, ui, transport, storage, pairing,
    openSettings: async url => { calls.openedSettings.push(url); return { ok: true }; },
    now: () => clock,
    retryDelay: 1800,
    autoSaveTimeout: 30,
    config: { version: '2.1.0', protocolVersion: 2, minProtocolVersion: 2 }
  });
  return {
    controller, ui, entry, textarea, calls, local, session,
    advance(ms) { clock += ms; },
    setCurrent(next) { currentEntry = next; },
    restoreEntry() { currentEntry = entry; }
  };
}

function bridgeHealth(extra = {}) {
  return {
    ok: true,
    service: 'paratranz-autofill-vscode-bridge',
    version: '2.1.0',
    protocolVersion: 2,
    minProtocolVersion: 2,
    instanceRole: 'primary',
    workspaceTrusted: true,
    rootConfigured: true,
    rootName: 'translations',
    ...extra
  };
}

function health(extra = {}) {
  return {
    ok: true,
    service: 'paratranz-autofill-dsh-gateway',
    version: '2.1.0',
    protocolVersion: 2,
    minProtocolVersion: 2,
    dataStatus: 'ready',
    dataVersion: '1.0.0',
    minDataVersion: '1.0.0',
    dataWarnings: [],
    installWarnings: [],
    credentialsConfigured: true,
    model: { provider: 'deepseek-account', model: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', reasoningEffort: 'low' },
    settingsUrl: 'http://127.0.0.1:17655/settings#token=test-local-token',
    ...extra
  };
}

function completedJob(result = {}) {
  return {
    ok: true,
    job: {
      id: 'job-1', status: 'completed', stage: 'completed',
      result: {
        translation: PROOF, proofread: true, unverified: false, uncertain: false,
        autoSaveSafe: true, warnings: [],
        model: { provider: 'deepseek-account', model: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', reasoningEffort: 'low' },
        ...result
      }
    }
  };
}

test('first browser-session start waits for an explicit mode; cancelling the Hunyuan confirmation starts nothing', async () => {
  const world = makeWorld({ mode: null, confirmDefault: false });
  await world.controller.init();
  await settle();
  assert.equal(world.ui.session.mode, null);
  assert.equal(world.ui.status.text, '请选择翻译模式');
  assert.equal(world.calls.transport.length, 0);
  const chosen = await world.controller.chooseMode('small');
  await settle();
  assert.equal(chosen, false);
  assert.equal(world.session.mode, null);
  assert.equal(world.calls.transport.length, 0);
  assert.equal(world.calls.confirmations.length, 1);
  assert.equal(world.calls.confirmations[0].kind, 'start-hunyuan');
  assert.match(world.calls.confirmations[0].title, /开始运行混元（MT3）/);
  assert.equal(world.ui.session.mode, null);
});

test('document mode maps the webpage path through VS Code and fills the empty box', async () => {
  const transport = async (target, method, path, body) => {
    assert.equal(target, 'vscode');
    if (method === 'GET' && path === '/health') return bridgeHealth();
    assert.equal(method, 'POST');
    assert.equal(path, '/v1/resolve-entry');
    assert.equal(body.webFilePath, '集中汉化/Ad Astra Origins/adastra_l_english.yml');
    assert.equal(body.key, 'k:0');
    return {
      ok: true, value: '在首都颁布§Y太空探索计划§!决议。', line: 123,
      document: { fileName: 'adastra_l_simp_chinese.yml', isDirty: true }
    };
  };
  const world = makeWorld({ transport });
  await world.controller.init();
  await settle();
  assert.equal(world.textarea.value, '在首都颁布§Y太空探索计划§!决议。');
  assert.equal(world.ui.status.state, 'success');
  assert.match(world.ui.status.text, /已填入第 123 行/);
  assert.match(world.ui.status.text, /已填入第 123 行.*未保存/);
});

test('existing text is never overwritten and no bridge request is sent', async () => {
  const world = makeWorld({ value: '人工已有译稿', transport: async () => { throw new Error('must not request'); } });
  await world.controller.init();
  await settle();
  assert.equal(world.textarea.value, '人工已有译稿');
  assert.equal(world.calls.transport.length, 0);
  assert.equal(world.calls.applied.length, 0);
  assert.equal(world.ui.status.text, '译文框已有内容，未改动');
});

test('manual edits made while a request is in flight are respected', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const world = makeWorld({
    transport: async (target, method, path) => {
      if (method === 'GET' && path === '/health') return bridgeHealth();
      await gate;
      return { ok: true, value: '用户刚输入的译稿_auto', line: 3, document: { fileName: 'x.yml' } };
    }
  });
  await world.controller.init();
  await settle();
  world.textarea.value = '用户刚输入的译稿';
  release();
  await settle();
  assert.equal(world.textarea.value, '用户刚输入的译稿');
  assert.equal(world.calls.applied.length, 0);
  assert.equal(world.ui.status.text, '译文框已有内容，未改动');
});

test('a late response is discarded after switching mode or disabling autofill', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const world = makeWorld({
    transport: async (target, method, path) => {
      if (method === 'GET' && path === '/health') return bridgeHealth();
      await gate;
      return { ok: true, value: '迟到译文', line: 3, document: { fileName: 'x.yml' } };
    }
  });
  await world.controller.init();
  await settle();
  world.controller.switchMode();
  release();
  await settle();
  assert.equal(world.textarea.value, '');
  assert.equal(world.calls.applied.length, 0);
  assert.equal(world.ui.session.mode, null);
});

test('API mode defaults to DSH proofreading, polls the job and fills its validated result', async () => {
  let polls = 0;
  const transport = async (target, method, path, body, calls) => {
    assert.equal(target, 'dsh');
    if (method === 'GET' && path === '/health') return health();
    if (method === 'POST' && path === '/v1/jobs') {
      assert.equal(body.source, SOURCE);
      assert.equal(body.skipProofread, false);
      return { ok: true, job: { id: 'job-1', status: 'queued', stage: 'queued' } };
    }
    if (method === 'GET' && path === '/v1/jobs/job-1') {
      polls += 1;
      if (polls === 1) return { ok: true, job: { id: 'job-1', status: 'proofreading', stage: 'dsh_proofreading' } };
      return completedJob();
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const world = makeWorld({ mode: 'api', transport });
  await world.controller.init();
  await settle();
  assert.equal(world.textarea.value, '');
  assert.equal(world.ui.status.text, 'DSH 任务排队中…');
  await world.controller.tick();
  await settle();
  assert.equal(polls, 1);
  assert.equal(world.ui.status.text, 'DSH 校对中…');
  await world.controller.tick();
  await settle();
  assert.equal(polls, 2);
  assert.equal(world.textarea.value, PROOF);
  assert.equal(world.ui.status.state, 'success');
  assert.match(world.ui.status.text, /DSH 校对译稿/);
  assert.match(world.ui.status.text, /DeepSeek-V4\.1-Flash · 思考 low/);
  assert.equal(world.calls.transport.some(call => call[1] === 'POST' && call[2] === '/v1/jobs'), true);
});

test('DSH stopped shows a warning and does not fill; skipping proofreading still needs the DSH gateway', async () => {
  const transport = async () => ({ ok: false, error: 'unreachable', detail: 'fetch failed' });
  const world = makeWorld({ mode: 'api', transport });
  await world.controller.init();
  await settle();
  assert.equal(world.textarea.value, '');
  assert.equal(world.ui.status.state, 'warning');
  assert.equal(world.ui.warning.text.includes('DSH 未启动'), true);
  assert.ok(world.ui.warning.actions.some(action => action.kind === 'retry'));
  assert.ok(world.ui.warning.actions.some(action => action.kind === 'skip-proofread'));
  world.controller.setSkipProofread(true);
  await settle();
  assert.equal(world.textarea.value, '');
  assert.equal(world.calls.transport.every(call => call[0] === 'dsh' && call[1] === 'GET' && call[2] === '/health'), true);
});

test('missing credentials yields a settings action and the link carries the gateway settings URL', async () => {
  const transport = async () => health({ credentialsConfigured: false });
  const world = makeWorld({ mode: 'api', transport });
  await world.controller.init();
  await settle();
  assert.equal(world.textarea.value, '');
  assert.match(world.ui.warning.text, /尚未配置有道智云/);
  assert.ok(world.ui.warning.actions.some(action => action.kind === 'credentials'));
  world.controller.handleAction('credentials');
  await settle();
  assert.deepEqual(world.calls.openedSettings, ['http://127.0.0.1:17655/settings#token=test-local-token']);
  assert.equal(world.calls.transport.some(call => call[1] === 'POST' && call[2] === '/v1/jobs'), false);
});

test('proofreading failure fills nothing and never falls back to the raw Youdao draft', async () => {
  const transport = async (target, method, path) => {
    if (path === '/health') return health();
    if (method === 'POST') return { ok: true, job: { id: 'job-1', status: 'queued', stage: 'queued' } };
    if (path === '/v1/jobs/job-1') return { ok: true, job: { id: 'job-1', status: 'failed', stage: 'failed', error: { code: 'proofread_failed', message: 'DSH 模型校对未正常完成（RATE_LIMIT）' } } };
    throw new Error('unexpected');
  };
  const world = makeWorld({ mode: 'api', transport });
  await world.controller.init();
  await settle();
  await world.controller.tick();
  await settle();
  assert.equal(world.textarea.value, '');
  assert.equal(world.ui.status.state, 'error');
  assert.match(world.ui.status.text, /校对失败/);
  assert.match(world.ui.warning.text, /未正常完成/);
  assert.equal(world.calls.applied.length, 0);
});

test('explicit skip fills the draft marked unverified and refuses auto-save even when the checkbox is on', async () => {
  const transport = async (target, method, path, body) => {
    if (path === '/health') return health();
    if (method === 'POST') {
      assert.equal(body.skipProofread, true);
      return completedJob({ translation: DRAFT, proofread: false, unverified: true, autoSaveSafe: true, warnings: [], model: null });
    }
    throw new Error('unexpected');
  };
  const world = makeWorld({ mode: 'api', local: { autoSave: true }, session: { skipProofread: true }, transport });
  await world.controller.init();
  await settle();
  assert.equal(world.textarea.value, DRAFT);
  assert.equal(world.ui.status.state, 'warning');
  assert.match(world.ui.status.text, /未校对/);
  assert.equal(world.calls.saveCalls, 0);
  assert.ok(world.ui.status.tooltip.includes('此路径禁止自动保存'));
  assert.equal(world.session.skipProofread, true);
});

test('clean DSH proofreading with auto-save on clicks once and reports success after page confirmation', async () => {
  const transport = async (target, method, path) => {
    if (path === '/health') return health();
    if (method === 'POST') return completedJob();
    throw new Error('unexpected');
  };
  const world = makeWorld({ mode: 'api', local: { autoSave: true }, transport });
  await world.controller.init();
  await settle();
  assert.equal(world.calls.saveCalls, 1);
  assert.equal(world.ui.status.state, 'success');
  assert.match(world.ui.status.text, /已填入并自动保存/);
  await world.controller.tick();
  await settle();
  assert.equal(world.calls.saveCalls, 1);
});

test('auto-save warnings and uncertain results never click Save', async () => {
  const transport = async (target, method, path) => {
    if (path === '/health') return health();
    if (method === 'POST') return completedJob({ translation: DRAFT, autoSaveSafe: false, uncertain: true, warnings: ['专名存疑'] });
    throw new Error('unexpected');
  };
  const world = makeWorld({ mode: 'api', local: { autoSave: true }, transport });
  await world.controller.init();
  await settle();
  assert.equal(world.textarea.value, DRAFT);
  assert.equal(world.ui.status.state, 'warning');
  assert.match(world.ui.status.text, /带提醒/);
  assert.equal(world.calls.saveCalls, 0);
});

test('auto-save failure or unconfirmed result stops after one click and asks for manual checking', async () => {
  for (const outcome of ['failed', 'unconfirmed']) {
    const transport = async (target, method, path) => {
      if (path === '/health') return health();
      if (method === 'POST') return completedJob();
      throw new Error('unexpected');
    };
    const world = makeWorld({
      mode: 'api', local: { autoSave: true }, transport,
      saveOutcome: { outcome, detail: outcome === 'failed' ? '页面报告保存失败' : '没有观察到明确的保存成功提示' }
    });
    await world.controller.init();
    await settle();
    assert.equal(world.calls.saveCalls, 1, outcome);
    assert.equal(world.ui.status.state, outcome === 'failed' ? 'error' : 'warning');
    assert.match(world.ui.warning.text, outcome === 'failed' ? /自动保存失败/ : /不会重复点击/);
    await world.controller.tick();
    await settle();
    assert.equal(world.calls.saveCalls, 1, outcome);
  }
});

test('a user edit during auto-save confirmation causes a warning and no saved claim', async () => {
  let releaseSave;
  let saveStarted;
  const gate = new Promise(resolve => { releaseSave = resolve; });
  const started = new Promise(resolve => { saveStarted = resolve; });
  const transport = async (target, method, path) => {
    if (path === '/health') return health();
    if (method === 'POST') return completedJob();
    throw new Error('unexpected');
  };
  const world = makeWorld({
    mode: 'api', local: { autoSave: true }, transport,
    clickAndAwaitSave: async () => {
      saveStarted();
      await gate;
      return { outcome: 'confirmed', detail: '页面显示保存成功' };
    }
  });
  await world.controller.init();
  await started;
  world.textarea.value = '用户在保存等待期间改写的译文';
  releaseSave();
  await settle();
  assert.equal(world.calls.saveCalls, 1);
  assert.equal(world.ui.status.state, 'warning');
  assert.match(world.ui.status.text, /自动保存期间词条或译文发生变化/);
  assert.doesNotMatch(world.ui.status.text, /已填入并自动保存/);
  assert.equal(world.textarea.value, '用户在保存等待期间改写的译文');
});

test('transient DSH failure retries only after the backoff window', async () => {
  let calls = 0;
  const transport = async (target, method, path) => {
    calls += 1;
    return { ok: false, error: 'unreachable' };
  };
  const world = makeWorld({ mode: 'api', transport });
  await world.controller.init();
  await settle();
  assert.equal(calls, 1);
  await world.controller.tick();
  await settle();
  assert.equal(calls, 1);
  world.advance(1801);
  await world.controller.tick();
  await settle();
  assert.equal(calls, 2);
});

test('root selection opens the Chrome directory browser and choosing a path sets it through the bridge', async () => {
  let chosen = { ok: false, error: 'no_localisation_files', message: '该目录下没有本地化文件' };
  const transport = async (target, method, path, body) => {
    if (path === '/health') return bridgeHealth();
    if (path === '/v1/resolve-entry') return { ok: false, error: 'root_not_configured', message: '尚未选择本地译文根目录' };
    if (path === '/v1/root/set') {
      assert.equal(body.path, 'E:\\译文');
      return chosen;
    }
    throw new Error('unexpected');
  };
  const world = makeWorld({ transport });
  await world.controller.init();
  await settle();
  assert.equal(world.ui.warning.text, '尚未在 VS Code 中选择本地译文根目录。');
  assert.ok(world.ui.warning.actions.some(action => action.kind === 'select-root'));
  world.controller.selectRoot();
  assert.equal(world.ui.browserOpened, 1);
  // The Chrome dialog displays this error inline itself; the current warning stays.
  const failed = await world.controller.chooseDirectory('E:\\译文');
  assert.equal(failed.ok, false);
  assert.match(failed.message, /没有本地化文件/);
  chosen = { ok: true, cancelled: false, root: 'E:\\译文', rootName: '译文', fileCount: 720 };
  const success = await world.controller.chooseDirectory('E:\\译文');
  await settle();
  assert.equal(success.fileCount, 720);
  assert.equal(world.calls.transport.filter(call => call[2] === '/v1/root/set').length, 2);
  assert.equal(world.calls.transport.some(call => call[2] === '/v1/root/select'), false);
});

test('APP mode uses DSH proofreading without Youdao API credentials and retains the app input after filling', async () => {
  let polls = 0;
  const transport = async (target, method, path, body) => {
    assert.equal(target, 'dsh');
    if (method === 'GET' && path === '/health') return health({ credentialsConfigured: false });
    if (method === 'POST' && path === '/v1/jobs') {
      assert.equal(body.provider, 'app');
      assert.equal(body.skipProofread, false);
      return { ok: true, job: { id: 'job-1', status: 'queued', stage: 'queued', provider: 'app' } };
    }
    if (method === 'GET' && path === '/v1/jobs/job-1') {
      polls += 1;
      if (polls === 1) {
        return { ok: true, job: { id: 'job-1', status: 'drafting', stage: 'youdao_draft', provider: 'app' } };
      }
      const completed = completedJob().job;
      return { ok: true, job: { ...completed, provider: 'app' } };
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const world = makeWorld({ mode: 'app', transport });
  await world.controller.init();
  await settle();
  assert.equal(world.ui.status.text, 'APP 任务排队中…');
  await world.controller.tick();
  await settle();
  assert.equal(polls, 1);
  assert.equal(world.ui.status.text, '有道 APP 翻译中…');
  await world.controller.tick();
  await settle();
  assert.equal(polls, 2);
  assert.equal(world.textarea.value, PROOF);
  assert.equal(world.ui.status.state, 'success');
  assert.equal(world.calls.transport.some(call => String(call[2]).includes('clear-app')), false);
  assert.equal(world.ui.warning, null);
  assert.equal(world.calls.transport.some(call => call[3]?.provider === 'api'), false);
});

test('APP skip-proofread behaves like API skip and leaves the desktop source untouched after filling', async () => {
  const transport = async (target, method, path, body) => {
    if (path === '/health') return health({ credentialsConfigured: false });
    if (method === 'POST' && path === '/v1/jobs') {
      assert.equal(body.provider, 'app');
      assert.equal(body.skipProofread, true);
      return completedJob({
        translation: DRAFT, proofread: false, unverified: true, autoSaveSafe: true, warnings: [], model: null
      });
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const world = makeWorld({ mode: 'app', local: { autoSave: true }, session: { skipProofread: true }, transport });
  await world.controller.init();
  await settle();
  assert.equal(world.textarea.value, DRAFT);
  assert.equal(world.calls.saveCalls, 0);
  assert.match(world.ui.status.text, /未校对/);
  assert.equal(world.calls.transport.some(call => String(call[2]).includes('clear-app')), false);
});

test('APP completion error maps to an APP-specific failure instead of an API credentials prompt', async () => {
  const transport = async (target, method, path) => {
    if (path === '/health') return health({ credentialsConfigured: false });
    if (method === 'POST') return { ok: true, job: { id: 'job-1', status: 'queued', stage: 'queued', provider: 'app' } };
    if (path === '/v1/jobs/job-1') return { ok: true, job: { id: 'job-1', status: 'failed', stage: 'failed', provider: 'app', error: { code: 'youdao_app_timeout', message: '等待有道翻译软件返回本次译文超时，未使用旧译文。' } } };
    throw new Error('unexpected');
  };
  const world = makeWorld({ mode: 'app', transport });
  await world.controller.init();
  await settle();
  await world.controller.tick();
  await settle();
  assert.equal(world.textarea.value, '');
  assert.equal(world.ui.status.text, '有道 APP 翻译超时，未填入');
  assert.match(world.ui.warning.text, /未使用旧译文/);
  assert.equal(world.ui.warning.actions.some(action => action.kind === 'credentials'), false);
});

test('theme choice is persisted locally and toggles between dark and light', async () => {
  const world = makeWorld({ mode: null, local: { theme: 'light' } });
  await world.controller.init();
  await settle();
  assert.equal(world.controller.getState().theme, 'light');
  assert.equal(world.ui.session.theme, 'light');
  assert.equal(world.local.theme, 'light');
  world.controller.toggleTheme();
  await settle();
  assert.equal(world.controller.getState().theme, 'dark');
  assert.equal(world.ui.session.theme, 'dark');
  assert.equal(world.local.theme, 'dark');
  world.controller.setTheme('light');
  assert.equal(world.local.theme, 'light');
});

test('proofreading model and effort selectors load from DSH and send an explicit target only when changed from the default', async () => {
  const catalog = {
    ok: true,
    default: {
      provider: 'deepseek-account', model: 'deepseek-flash',
      name: 'DeepSeek-V4.1-Flash', reasoningEffort: 'low'
    },
    models: [
      {
        provider: 'deepseek-account', model: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash',
        defaultEffort: 'high', efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }]
      },
      {
        provider: 'deepseek-account', model: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro',
        defaultEffort: 'high', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }]
      }
    ]
  };
  const jobBodies = [];
  const transport = async (target, method, path, body) => {
    if (path === '/v1/proofread-options') return catalog;
    if (path === '/health') return health();
    if (method === 'POST' && path === '/v1/jobs') {
      jobBodies.push(body);
      return completedJob();
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const world = makeWorld({ mode: null, transport });
  await world.controller.init();
  await settle();
  await world.controller.refreshProofreadOptions();
  await settle();
  assert.equal(world.controller.getState().proofreadCatalogStatus, 'ready');
  assert.equal(world.controller.getState().proofreadTarget, null);
  assert.equal(world.controller.getState().proofreadOptions.default.reasoningEffort, 'low');

  world.controller.setProofreadModel('deepseek-v4-pro');
  await settle();
  assert.deepEqual(world.controller.getState().proofreadTarget, {
    provider: 'deepseek-account', model: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro', reasoningEffort: 'high'
  });
  assert.equal(world.local.proofreadTarget.model, 'deepseek-v4-pro');

  world.controller.setProofreadEffort('low');
  await settle();
  world.controller.chooseMode('api');
  await settle();
  assert.equal(jobBodies.length, 1);
  assert.deepEqual(jobBodies[0].proofreadTarget, {
    provider: 'deepseek-account', model: 'deepseek-v4-pro', reasoningEffort: 'low'
  });

  world.controller.setProofreadModel('deepseek-flash');
  await settle();
  assert.equal(world.controller.getState().proofreadTarget, null);
  assert.equal(world.local.proofreadTarget, null);
});

test('the default proofreading setting sends no target override, which makes the gateway use DeepSeek-V4.1-Flash low', async () => {
  const jobBodies = [];
  const transport = async (target, method, path, body) => {
    if (path === '/health') return health();
    if (method === 'POST' && path === '/v1/jobs') {
      jobBodies.push(body);
      return completedJob();
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const world = makeWorld({ mode: 'api', transport });
  await world.controller.init();
  await settle();
  assert.equal(jobBodies.length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(jobBodies[0], 'proofreadTarget'), false);
  assert.equal(world.controller.getState().proofreadTarget, null);
});

test('a saved custom proofreading target survives reload and an unavailable catalog leaves it untouched', async () => {
  const saved = {
    provider: 'deepseek-account', model: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro', reasoningEffort: 'low'
  };
  const transport = async () => ({ ok: false, error: 'unreachable' });
  const world = makeWorld({ mode: null, transport, local: { proofreadTarget: saved } });
  await world.controller.init();
  await settle();
  assert.deepEqual(world.controller.getState().proofreadTarget, saved);
  await world.controller.refreshProofreadOptions();
  await settle();
  assert.equal(world.controller.getState().proofreadCatalogStatus, 'error');
  assert.deepEqual(world.controller.getState().proofreadTarget, saved);
});

function hunyuanHealth(extra = {}) {
  return health({
    credentialsConfigured: false,
    hunyuanModeAvailable: true,
    hunyuan: { available: true, running: false, starting: false, owned: false, model: 'Hy-MT3-Q5' },
    ...extra
  });
}

function hunyuanCompleted(extra = {}) {
  const response = completedJob({ draftProvider: 'hunyuan', ...extra });
  response.job.provider = 'hunyuan';
  return response;
}

test('confirmed small mode explicitly starts Hunyuan, shows draft stages, fills only DSH proof and forbids skipping proofreading', async () => {
  let polls = 0;
  let starts = 0;
  const jobBodies = [];
  const transport = async (target, method, path, body) => {
    assert.equal(target, 'dsh');
    if (method === 'GET' && path === '/health') return hunyuanHealth();
    if (method === 'POST' && path === '/v1/hunyuan/start') {
      starts += 1;
      assert.deepEqual(body, {});
      return { ok: true, hunyuan: { available: true, running: true, starting: false, owned: true } };
    }
    if (method === 'POST' && path === '/v1/jobs') {
      jobBodies.push(body);
      return { ok: true, job: { id: 'job-hy-1', status: 'queued', stage: 'queued', provider: 'hunyuan' } };
    }
    if (method === 'GET' && path === '/v1/jobs/job-hy-1') {
      polls += 1;
      if (polls === 1) return { ok: true, job: { id: 'job-hy-1', status: 'drafting', stage: 'hunyuan_draft', provider: 'hunyuan' } };
      return hunyuanCompleted();
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const world = makeWorld({ mode: null, transport, session: { skipProofread: true } });
  await world.controller.init();
  await settle();
  assert.equal(world.calls.transport.length, 0);

  assert.equal(await world.controller.chooseMode('small'), true);
  await settle();
  assert.equal(world.calls.confirmations.length, 1);
  assert.equal(world.calls.confirmations[0].kind, 'start-hunyuan');
  assert.match(world.calls.confirmations[0].title, /开始运行混元（MT3）/);
  assert.equal(world.ui.session.mode, 'small');
  assert.equal(world.session.mode, 'small');
  assert.equal(starts, 1);
  assert.equal(jobBodies.length, 1);
  assert.equal(jobBodies[0].provider, 'hunyuan');
  assert.equal(jobBodies[0].skipProofread, false);
  assert.equal(jobBodies[0].source, SOURCE);
  assert.equal(world.ui.status.text, '混元（MT3）任务排队中…');
  assert.equal(world.textarea.value, '');
  const paths = world.calls.transport.map(call => `${call[1]} ${call[2]}`);
  assert.equal(paths.indexOf('POST /v1/hunyuan/start') < paths.indexOf('POST /v1/jobs'), true);

  await world.controller.tick();
  await settle();
  assert.equal(polls, 1);
  assert.equal(world.ui.status.text, '混元（MT3）初译中…');
  assert.equal(world.textarea.value, '');
  await world.controller.tick();
  await settle();
  assert.equal(polls, 2);
  assert.equal(world.textarea.value, PROOF);
  assert.equal(world.ui.status.state, 'success');
  assert.match(world.ui.status.text, /已填入混元初稿经 DSH 校稿/);
  assert.match(world.ui.status.text, /DeepSeek-V4\.1-Flash · 思考 low/);
  assert.match(world.ui.status.tooltip, /混元（MT3）初译、经 DSH 校对并通过保护片段校验/);
  assert.equal(world.calls.statuses.some(item => /未校对|有道初稿/.test(item.text)), false);

  world.controller.setSkipProofread(true);
  await settle();
  assert.equal(world.controller.getState().skipProofread, false);
  assert.equal(world.session.skipProofread, false);
});

test('small-mode processing of later entries is automatic after the single confirmation', async () => {
  let jobs = 0;
  const jobBodies = [];
  const transport = async (target, method, path, body) => {
    if (method === 'GET' && path === '/health') return hunyuanHealth();
    if (method === 'POST' && path === '/v1/hunyuan/start') {
      assert.deepEqual(body, {});
      return { ok: true, hunyuan: { running: true } };
    }
    if (method === 'POST' && path === '/v1/jobs') {
      jobBodies.push(body);
      jobs += 1;
      return { ok: true, job: { id: `job-${jobs}`, status: 'queued', stage: 'queued', provider: 'hunyuan' } };
    }
    if (method === 'POST' && path.endsWith('/cancel')) return { ok: true, job: { status: 'cancelled' } };
    throw new Error(`unexpected ${method} ${path}`);
  };
  const world = makeWorld({ mode: null, transport });
  await world.controller.init();
  await settle();
  await world.controller.chooseMode('small');
  await settle();
  assert.equal(jobBodies.length, 1);
  const secondTextarea = { value: '', disabled: false, readOnly: false, isConnected: true };
  world.setCurrent({ ...world.entry, key: 'k:1', textarea: secondTextarea });
  await world.controller.tick();
  await settle();
  assert.equal(jobBodies.length, 2);
  assert.equal(jobBodies[1].key, 'k:1');
  assert.equal(jobBodies[1].provider, 'hunyuan');
  assert.equal(world.calls.confirmations.length, 1);
  assert.equal(world.calls.transport.filter(call => call[2] === '/v1/hunyuan/start').length, 2);
  assert.equal(secondTextarea.value, '');
  assert.equal(world.calls.transport.some(call => call[2] === '/v1/jobs/job-1/cancel'), true);
});

test('a persisted small-mode session is never resumed after reload and its leftover model is stopped', async () => {
  const requests = [];
  const world = makeWorld({
    mode: 'small',
    transport: async (...args) => {
      requests.push(args);
      assert.equal(args[0], 'dsh');
      assert.equal(args[1], 'POST');
      assert.equal(args[2], '/v1/hunyuan/stop');
      assert.deepEqual(args[3], {});
      return { ok: true, hunyuan: { available: true, running: false, stopped: true } };
    }
  });
  await world.controller.init();
  await settle();
  assert.equal(world.controller.getState().mode, null);
  assert.equal(world.ui.session.mode, null);
  assert.equal(world.session.mode, null);
  assert.equal(world.calls.confirmations.length, 0);
  assert.equal(world.calls.transport.length, 1);
  assert.equal(requests.length, 1);
  assert.equal(world.calls.transport.some(call => call[2] !== '/v1/hunyuan/stop'), false);
  assert.match(world.ui.status.text, /已停止上次的混元并释放显存/);
});

test('leaving small mode asks once, honours cancel, then cancels the job and stops Hunyuan on confirmation', async () => {
  let answer = false;
  let jobs = 1;
  let stopCalls = 0;
  const transport = async (target, method, path, body) => {
    if (method === 'GET' && path === '/health') return health({ credentialsConfigured: true, hunyuanModeAvailable: true });
    if (method === 'POST' && path === '/v1/hunyuan/start') return { ok: true, hunyuan: { running: true } };
    if (method === 'POST' && path === '/v1/jobs') {
      jobs += 1;
      return { ok: true, job: { id: `job-${jobs}`, status: 'queued', stage: 'queued', provider: body.provider } };
    }
    if (method === 'POST' && path === '/v1/jobs/job-2/cancel') return { ok: true, job: { status: 'cancelled' } };
    if (method === 'POST' && path === '/v1/hunyuan/stop') {
      stopCalls += 1;
      assert.deepEqual(body, {});
      return { ok: true, hunyuan: { available: true, running: false, starting: false, owned: false, stopped: true } };
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const world = makeWorld({
    mode: null, transport,
    confirmAction: options => options.kind === 'start-hunyuan' ? true : answer
  });
  await world.controller.init();
  await settle();
  await world.controller.chooseMode('small');
  await settle();
  assert.equal(world.ui.status.text, '混元（MT3）任务排队中…');
  assert.ok(world.controller.getState().active);

  const cancelledSwitch = await world.controller.switchMode();
  await settle();
  assert.equal(cancelledSwitch, false);
  assert.equal(world.calls.confirmations.at(-1).kind, 'stop-hunyuan');
  assert.match(world.calls.confirmations.at(-1).title, /切换模式并停止混元（MT3）/);
  assert.equal(world.controller.getState().mode, 'small');
  assert.equal(stopCalls, 0);
  assert.ok(world.controller.getState().active);
  assert.equal(world.calls.transport.some(call => call[2] === '/v1/hunyuan/stop'), false);

  answer = true;
  const switched = await world.controller.switchMode();
  await settle();
  assert.equal(switched, true);
  assert.equal(stopCalls, 1);
  assert.equal(world.calls.transport.some(call => call[2] === '/v1/jobs/job-2/cancel'), true);
  assert.equal(world.controller.getState().mode, null);
  assert.equal(world.controller.getState().active, null);
  assert.equal(world.ui.session.mode, null);
  assert.equal(world.session.mode, null);
  assert.match(world.ui.status.text, /已停止混元并释放显存/);

  world.controller.chooseMode('api');
  await settle();
  assert.equal(world.controller.getState().mode, 'api');
  assert.equal(world.calls.confirmations.length, 3);
  assert.deepEqual(world.calls.confirmations.map(item => item.kind), ['start-hunyuan', 'stop-hunyuan', 'stop-hunyuan']);
  assert.equal(world.calls.transport.filter(call => call[2] === '/v1/hunyuan/stop').length, 1);
});

test('a failed stop still leaves small mode but explicitly warns that VRAM may not be released', async () => {
  let stopFails = true;
  const transport = async (target, method, path) => {
    if (method === 'GET' && path === '/health') return hunyuanHealth({ credentialsConfigured: true });
    if (method === 'POST' && path === '/v1/hunyuan/start') return { ok: true, hunyuan: { running: true } };
    if (method === 'POST' && path === '/v1/jobs') return hunyuanCompleted({ translation: PROOF });
    if (method === 'POST' && path === '/v1/hunyuan/stop') {
      if (stopFails) return { ok: false, error: 'hunyuan_stop_failed', message: '仍检测到本机服务' };
      return { ok: true, hunyuan: { running: false, stopped: true } };
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const world = makeWorld({ mode: null, transport, confirmAction: () => true });
  await world.controller.init();
  await settle();
  await world.controller.chooseMode('small');
  await settle();
  assert.equal(world.textarea.value, PROOF);
  await world.controller.switchMode();
  await settle();
  assert.equal(world.controller.getState().mode, null);
  assert.equal(world.ui.status.state, 'warning');
  assert.match(world.ui.status.text, /混元可能仍在运行/);
  assert.match(world.ui.warning.text, /显存可能尚未释放/);
  assert.match(world.ui.warning.text, /仍检测到本机服务/);
  assert.match(world.ui.warning.text, /stop_server\.cmd/);
  assert.deepEqual(world.ui.warning.actions.map(item => item.kind), ['retry-stop-hunyuan']);

  world.controller.chooseMode('api');
  await settle();
  assert.equal(world.controller.getState().mode, 'api');
  assert.match(world.ui.warning.text, /显存可能尚未释放/, 'selecting another mode must not hide an unconfirmed stop');
  assert.notEqual(world.controller.getState().stopWarning, null);

  stopFails = false;
  world.controller.handleAction('retry-stop-hunyuan');
  await settle();
  assert.equal(world.controller.getState().stopWarning, null);
  assert.equal(world.ui.warning, null);
  assert.equal(world.calls.transport.filter(call => call[2] === '/v1/hunyuan/stop').length, 2);
});

test('Hunyuan start failure fills nothing, offers only retry and never submits a translation job', async () => {
  const transport = async (target, method, path) => {
    if (method === 'GET' && path === '/health') return hunyuanHealth();
    if (method === 'POST' && path === '/v1/hunyuan/start') {
      return { ok: false, error: 'hunyuan_start_failed', message: '显存不足，模型没有加载完成' };
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const world = makeWorld({ mode: null, transport, local: { autoSave: true } });
  await world.controller.init();
  await settle();
  await world.controller.chooseMode('small');
  await settle();
  assert.equal(world.controller.getState().mode, 'small');
  assert.equal(world.calls.transport.some(call => call[2] === '/v1/jobs'), false);
  assert.equal(world.textarea.value, '');
  assert.equal(world.ui.status.state, 'error');
  assert.match(world.ui.status.text, /混元（MT3）启动失败/);
  assert.match(world.ui.warning.text, /显存不足/);
  assert.deepEqual(world.ui.warning.actions.map(item => item.kind), ['retry']);
  assert.equal(world.calls.saveCalls, 0);
});

test('small mode with DSH unreachable or proofreading failure never bypasses DSH or falls back to the Hunyuan draft', async () => {
  const unreachable = makeWorld({ mode: null, transport: async () => ({ ok: false, error: 'unreachable' }) });
  await unreachable.controller.init();
  await settle();
  await unreachable.controller.chooseMode('small');
  await settle();
  assert.equal(unreachable.ui.status.state, 'warning');
  assert.match(unreachable.ui.warning.text, /小模型模式必须经过 DSH 网关与校对/);
  assert.deepEqual(unreachable.ui.warning.actions.map(item => item.kind), ['retry']);

  let polls = 0;
  const transport = async (target, method, path) => {
    if (method === 'GET' && path === '/health') return hunyuanHealth();
    if (method === 'POST' && path === '/v1/hunyuan/start') return { ok: true, hunyuan: { running: true } };
    if (method === 'POST' && path === '/v1/jobs') return { ok: true, job: { id: 'job-hy-fail', status: 'queued', stage: 'queued', provider: 'hunyuan' } };
    if (method === 'GET' && path === '/v1/jobs/job-hy-fail') {
      polls += 1;
      if (polls === 1) return { ok: true, job: { id: 'job-hy-fail', status: 'proofreading', stage: 'dsh_proofreading', provider: 'hunyuan' } };
      return { ok: true, job: { id: 'job-hy-fail', status: 'failed', stage: 'failed', provider: 'hunyuan', error: { code: 'proofread_failed', message: 'DSH 校对模型失败' } } };
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const failed = makeWorld({ mode: null, transport });
  await failed.controller.init();
  await settle();
  await failed.controller.chooseMode('small');
  await settle();
  await failed.controller.tick();
  await settle();
  await failed.controller.tick();
  await settle();
  assert.equal(failed.textarea.value, '');
  assert.equal(failed.ui.status.state, 'error');
  assert.match(failed.ui.status.text, /DSH 校对失败/);
  assert.deepEqual(failed.ui.warning.actions.map(item => item.kind), ['retry']);
  assert.equal(failed.calls.applied.length, 0);
});

test('protocol mismatch blocks both VS Code bridge and DSH gateway without offering skip-proofread', async () => {
  const bridgeOld = makeWorld({
    mode: 'document',
    transport: async (target, method, path) => {
      if (path === '/health') return bridgeHealth({ protocolVersion: 1, version: '2.0.0' });
      throw new Error('must not call resolve-entry');
    }
  });
  await bridgeOld.controller.init();
  await settle();
  assert.equal(bridgeOld.textarea.value, '');
  assert.equal(bridgeOld.ui.status.state, 'error');
  assert.match(bridgeOld.ui.status.text, /协议版本不匹配/);
  assert.match(bridgeOld.ui.warning.text, /v2/);
  assert.match(bridgeOld.ui.warning.text, /v1/);

  const gatewayLegacy = makeWorld({
    mode: 'api',
    transport: async (target, method, path) => {
      if (path === '/health') return health({ protocolVersion: undefined, version: '2.0.0' });
      throw new Error('must not submit job');
    }
  });
  await gatewayLegacy.controller.init();
  await settle();
  assert.equal(gatewayLegacy.textarea.value, '');
  assert.equal(gatewayLegacy.ui.status.state, 'error');
  assert.match(gatewayLegacy.ui.status.text, /协议版本不匹配/);
  assert.equal(gatewayLegacy.ui.warning.actions.some(a => a.kind === 'skip-proofread'), false);

  const gateway426 = makeWorld({
    mode: 'api',
    transport: async () => ({ ok: false, httpStatus: 426, error: 'protocol_mismatch', message: '协议不匹配：需要 v2' })
  });
  await gateway426.controller.init();
  await settle();
  assert.equal(gateway426.ui.status.state, 'error');
  assert.match(gateway426.ui.status.text, /协议版本不匹配/);
  assert.equal(gateway426.ui.warning.actions.some(a => a.kind === 'skip-proofread'), false);
});

test('gateway unauthorized and token_not_configured offer open-pairing and never offer skip-proofread', async () => {
  for (const errorCode of ['unauthorized', 'token_not_configured']) {
    const world = makeWorld({
      mode: 'api',
      transport: async () => ({ ok: false, error: errorCode })
    });
    await world.controller.init();
    await settle();
    assert.equal(world.textarea.value, '');
    assert.equal(world.ui.status.state, 'error');
    assert.equal(world.ui.warning.actions.some(a => a.kind === 'open-pairing'), true, errorCode);
    assert.equal(world.ui.warning.actions.some(a => a.kind === 'skip-proofread'), false, errorCode);
    world.controller.handleAction('open-pairing');
    assert.equal(world.calls.pairingOpened, 1);
  }
});

test('gateway blocking dataStatus prevents proofreading jobs with clear status messages', async () => {
  const cases = [
    ['missing_config', /资料仓库未配置/],
    ['invalid_path', /资料仓库路径无效/],
    ['missing_rules', /缺少翻译规范\.txt/],
    ['version_too_old', /资料仓库版本过旧/]
  ];
  for (const [dataStatus, pattern] of cases) {
    const world = makeWorld({
      mode: 'api',
      transport: async (target, method, path) => {
        if (path === '/health') return health({ dataStatus, dataVersion: '0.9.0', minDataVersion: '1.0.0' });
        throw new Error(`must not submit job for ${dataStatus}`);
      }
    });
    await world.controller.init();
    await settle();
    assert.equal(world.textarea.value, '');
    assert.match(world.ui.status.text, pattern, dataStatus);
  }
});

test('gateway non-blocking dataWarnings and installWarnings stay visible while allowing translation to finish', async () => {
  const world = makeWorld({
    mode: 'api',
    transport: async (target, method, path) => {
      if (path === '/health') {
        return health({
          dataVersion: '1.0.2',
          dataWarnings: ['data_pull_failed', 'data_stale', 'glossary_missing'],
          installWarnings: ['gateway_install_not_linked'],
          dataSync: { lastPullStatus: 'failed', lastPullError: 'network timeout' }
        });
      }
      if (method === 'POST' && path === '/v1/jobs') return completedJob();
      throw new Error(`unexpected ${method} ${path}`);
    }
  });
  await world.controller.init();
  await settle();
  assert.equal(world.textarea.value, PROOF);
  assert.equal(world.ui.status.state, 'success');
  assert.ok(world.ui.warning, 'non-blocking warning should remain visible after completion');
  assert.match(world.ui.warning.text, /拉取失败/);
  assert.match(world.ui.warning.text, /network timeout/);
  assert.match(world.ui.warning.text, /1\.0\.2/);
  assert.match(world.ui.warning.text, /已过期/);
  assert.match(world.ui.warning.text, /术语本/);
  assert.match(world.ui.warning.text, /链接安装/);
});

test('savePairingConfig rechecks both services and resumes filling', async () => {
  let paired = false;
  const world = makeWorld({
    mode: 'api',
    transport: async (target, method, path) => {
      if (!paired) return { ok: false, error: 'token_not_configured' };
      if (target === 'vscode' && path === '/health') return bridgeHealth();
      if (target === 'dsh' && path === '/health') return health();
      if (target === 'dsh' && method === 'POST' && path === '/v1/jobs') return completedJob();
      throw new Error(`unexpected ${target} ${method} ${path}`);
    },
    pairing: {
      async getLocalConfig() { return { ok: true, vscode: { configured: paired, source: paired ? 'storage' : 'none' }, dsh: { configured: paired, source: paired ? 'storage' : 'none' } }; },
      async setLocalConfig() { paired = true; return { ok: true, hasStorageOverride: true, vscode: { configured: true, source: 'storage' }, dsh: { configured: true, source: 'storage' } }; },
      async clearLocalConfig() { paired = false; return { ok: true, hasStorageOverride: false, vscode: { configured: false, source: 'none' }, dsh: { configured: false, source: 'none' } }; }
    }
  });
  await world.controller.init();
  await settle();
  assert.equal(world.textarea.value, '');
  await world.controller.savePairingConfig('{"vscodeToken":"a","dshToken":"b"}');
  await settle();
  assert.equal(world.textarea.value, PROOF);
  assert.match(world.controller.getState().pairingMessage, /桥接：已连接/);
  assert.match(world.controller.getState().pairingMessage, /网关：已连接/);
});
