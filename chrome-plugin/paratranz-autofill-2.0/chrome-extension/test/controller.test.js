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
  const calls = { transport: [], statuses: [], warnings: [], sessions: [], saveCalls: 0, applied: [], openedSettings: [] };
  let clock = 10000;
  let currentEntry = entry;
  let saveOutcome = options.saveOutcome || { outcome: 'confirmed', detail: '页面显示保存成功' };
  const transportImpl = options.transport || (async () => ({ ok: false, error: 'unscripted' }));
  const transport = async (...args) => {
    calls.transport.push(args);
    return transportImpl(...args, calls);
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
    setSession(next) { this.session = { ...next }; calls.sessions.push({ ...next }); },
    setStatus(state, text, tooltip = text) { this.status = { state, text, tooltip }; calls.statuses.push({ state, text, tooltip }); },
    setWarning(next) { this.warning = next; calls.warnings.push(next); }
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
    page, ui, transport, storage,
    openSettings: async url => { calls.openedSettings.push(url); return { ok: true }; },
    now: () => clock,
    retryDelay: 1800,
    autoSaveTimeout: 30
  });
  return {
    controller, ui, entry, textarea, calls, local, session,
    advance(ms) { clock += ms; },
    setCurrent(next) { currentEntry = next; },
    restoreEntry() { currentEntry = entry; }
  };
}

function health(extra = {}) {
  return {
    ok: true,
    credentialsConfigured: true,
    model: { provider: 'deepseek-account', model: 'deepseek-flash' },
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
        autoSaveSafe: true, warnings: [], model: { provider: 'p', model: 'm' }, ...result
      }
    }
  };
}

test('first browser-session start waits for an explicit mode and never starts small model mode', async () => {
  const world = makeWorld({ mode: null });
  await world.controller.init();
  await settle();
  assert.equal(world.ui.session.mode, null);
  assert.equal(world.ui.status.text, '请选择翻译模式');
  assert.equal(world.calls.transport.length, 0);
  world.controller.chooseMode('small');
  await settle();
  assert.equal(world.session.mode, null);
  assert.equal(world.calls.transport.length, 0);
});

test('document mode maps the webpage path through VS Code and fills the empty box', async () => {
  const transport = async (target, method, path, body) => {
    assert.equal(target, 'vscode');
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
    transport: async () => {
      await gate;
      return { ok: true, value: '自动结果', line: 3, document: { fileName: 'x.yml' } };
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
    transport: async () => {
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

test('root selection action and cancel/error feedback are wired to the VS Code bridge', async () => {
  let selection = { ok: true, cancelled: true };
  const transport = async (target, method, path, body) => {
    if (path === '/v1/resolve-entry') return { ok: false, error: 'root_not_configured', message: '尚未选择本地译文根目录' };
    if (path === '/v1/root/select') return selection;
    throw new Error('unexpected');
  };
  const world = makeWorld({ transport });
  await world.controller.init();
  await settle();
  assert.equal(world.ui.warning.text, '尚未在 VS Code 中选择本地译文根目录。');
  assert.ok(world.ui.warning.actions.some(action => action.kind === 'select-root'));
  await world.controller.selectRoot();
  await settle();
  assert.match(world.ui.warning.text, /没有选择译文根目录/);
  selection = { ok: true, cancelled: false, root: 'D:/译文', rootName: '译文' };
  await world.controller.selectRoot();
  await settle();
  assert.equal(world.calls.transport.filter(call => call[2] === '/v1/root/select').length, 2);
});
