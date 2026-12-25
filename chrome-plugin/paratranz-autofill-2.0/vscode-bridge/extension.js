'use strict';

const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const config = require('./src/config');
const { createBridgeServer, probeExistingBridge, BridgeError } = require('./src/bridge-server');
const { parseLocalisation } = require('./src/loc-parser');
const { scanLocalisationFiles, chooseLocalFile } = require('./src/file-resolver');
const { listDirectory: readDirectory } = require('./src/directory-browser');

const STANDBY_RETRY_MS = 10 * 1000;

let bridge = null;
let runtimeConfig = null;
let output = null;
let statusBarItem = null;
let selectionInProgress = null;
let fileIndex = { root: '', files: null, at: 0 };
let bridgeState = 'starting'; // 'starting' | 'primary' | 'standby' | 'conflict' | 'error'
let bridgeMessage = '';
let standbyTimer = null;
let startingBridge = false;

function log(message) {
  output?.appendLine(`[${new Date().toLocaleTimeString()}] ${message}`);
}

function rootSetting() {
  return String(vscode.workspace.getConfiguration('paratranzAutofill').get('translationRoot') || '').trim();
}

function configuredPortOverride() {
  const value = vscode.workspace.getConfiguration('paratranzAutofill').get('bridgePort');
  return Number.isInteger(value) && value > 0 && value <= 65535 ? value : undefined;
}

function endpointLabel() {
  if (!runtimeConfig) return `http://${config.HOST}:${config.PORT}`;
  return `http://${runtimeConfig.host}:${runtimeConfig.port}`;
}

function requireTrusted() {
  if (!vscode.workspace.isTrusted) {
    throw new BridgeError('workspace_untrusted', 'VS Code 当前工作区未受信任，请先在工作区信任提示或“管理信任”中信任它', 409);
  }
}

function stopStandbyWatchdog() {
  if (standbyTimer) {
    clearInterval(standbyTimer);
    standbyTimer = null;
  }
}

function startStandbyWatchdog() {
  if (standbyTimer) return;
  standbyTimer = setInterval(() => {
    tryStartBridge({ isRetry: true }).catch(error => {
      log(`备援桥接探测失败：${describeError(error)}`);
    });
  }, STANDBY_RETRY_MS);
  standbyTimer.unref?.();
}

function updateStatusBar() {
  if (!statusBarItem) return;
  const root = rootSetting();
  const endpoint = endpointLabel();

  if (bridgeState === 'conflict') {
    statusBarItem.text = '$(error) ParaTranz自动装弹机：端口冲突';
    statusBarItem.command = 'paratranzAutofill.showLog';
    statusBarItem.tooltip = bridgeMessage || `本地端口 ${endpoint} 已被其他程序占用。点击查看日志。`;
    statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    return;
  }
  if (bridgeState === 'error') {
    statusBarItem.text = '$(warning) ParaTranz自动装弹机：桥接异常';
    statusBarItem.command = 'paratranzAutofill.showLog';
    statusBarItem.tooltip = bridgeMessage || `本地桥接启动异常（${endpoint}）。点击查看日志。`;
    statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    return;
  }
  if (bridgeState === 'standby') {
    statusBarItem.text = '$(link) ParaTranz自动装弹机：共用其他窗口桥接';
    statusBarItem.command = 'paratranzAutofill.showLog';
    statusBarItem.tooltip = `另一 VS Code 窗口已在 ${endpoint} 提供桥接，当前窗口处于备援模式（原窗口关闭后自动接管）。\n译文根目录：${root || '（尚未选择）'}\n点击查看日志。`;
    statusBarItem.backgroundColor = undefined;
    return;
  }

  if (!vscode.workspace.isTrusted) {
    statusBarItem.text = '$(warning) ParaTranz自动装弹机：工作区未受信任';
    statusBarItem.command = 'paratranzAutofill.chooseRoot';
    statusBarItem.tooltip = '信任此工作区后，ParaTranz自动装弹机 2.0 才能读取本地译文。点击查看信任提示。';
    statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    return;
  }
  if (!root) {
    statusBarItem.text = '$(warning) ParaTranz自动装弹机：尚未选择译文目录';
    statusBarItem.command = 'paratranzAutofill.chooseRoot';
    statusBarItem.tooltip = '点击选择译文根目录（VS Code 原生文件夹选择框）。也可以在 ParaTranz 页面右下角使用图形目录选择器。';
    statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    return;
  }
  statusBarItem.command = 'paratranzAutofill.showLog';
  statusBarItem.text = '$(lock) ParaTranz自动装弹机：桥接就绪';
  statusBarItem.tooltip = `译文根目录：${root}\n本地桥接：${endpoint}\n点击查看日志。`;
  statusBarItem.backgroundColor = undefined;
}

async function setRootPath(inputPath) {
  requireTrusted();
  if (typeof inputPath !== 'string' || !inputPath.trim() || inputPath.length > 4096 || inputPath.includes('\0')) {
    throw new BridgeError('invalid_directory', '目录路径无效', 400);
  }
  const selected = path.resolve(inputPath.trim());
  let stat;
  try {
    stat = await fs.promises.stat(selected);
  } catch {
    throw new BridgeError('root_not_readable', '选择的目录不存在或不可访问', 400);
  }
  if (!stat.isDirectory()) {
    throw new BridgeError('root_not_directory', '选择的路径不是文件夹', 400);
  }
  let files;
  try {
    files = await scanLocalisationFiles(selected);
  } catch (error) {
    if (error?.name === 'ResolverError') {
      throw new BridgeError(error.code || 'root_unreadable', error.message || '无法读取目录', error.status || 409, error.details);
    }
    throw error;
  }
  if (files.length === 0) {
    throw new BridgeError('no_localisation_files', '该目录下没有找到 .yml/.yaml 本地化文件，请进入包含译文的文件夹后再选择', 422);
  }
  await vscode.workspace.getConfiguration('paratranzAutofill').update(
    'translationRoot',
    selected,
    vscode.ConfigurationTarget.Global
  );
  fileIndex = { root: '', files: null, at: 0 };
  log(`已设置译文根目录：${selected}（发现 ${files.length} 个本地化文件）`);
  updateStatusBar();
  return {
    cancelled: false,
    root: selected,
    rootName: path.basename(selected) || selected,
    fileCount: files.length
  };
}

async function chooseRoot() {
  requireTrusted();
  if (selectionInProgress) return selectionInProgress;
  selectionInProgress = (async () => {
    const current = rootSetting();
    const defaultUri = current && fs.existsSync(current) ? vscode.Uri.file(current) : undefined;
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      defaultUri,
      title: '选择 ParaTranz 译文根目录',
      openLabel: '选择为译文根目录'
    });
    if (!picked || picked.length === 0) {
      return { cancelled: true };
    }
    return setRootPath(picked[0].fsPath);
  })();
  try {
    return await selectionInProgress;
  } finally {
    selectionInProgress = null;
  }
}

async function getFiles(root) {
  const now = Date.now();
  if (fileIndex.root === root && fileIndex.files && now - fileIndex.at < 1500) return fileIndex.files;
  const files = await scanLocalisationFiles(root);
  fileIndex = { root, files, at: Date.now() };
  return files;
}

async function resolveEntry({ webFilePath, key }) {
  requireTrusted();
  const root = rootSetting();
  if (!root) {
    throw new BridgeError('root_not_configured', '尚未选择本地译文根目录', 409);
  }
  let chosen;
  try {
    const files = await getFiles(root);
    chosen = chooseLocalFile(root, webFilePath, files);
  } catch (error) {
    if (error?.name === 'ResolverError') {
      throw new BridgeError(error.code || 'resolve_failed', error.message || '查找译文失败', error.status || 409, error.details);
    }
    throw error;
  }

  let document;
  try {
    document = await vscode.workspace.openTextDocument(vscode.Uri.file(chosen.absolutePath));
    await vscode.window.showTextDocument(document, { preview: false, preserveFocus: false });
  } catch (error) {
    throw new BridgeError('cannot_open_file', 'VS Code 打开本地译文失败：' + (error.message || error), 500);
  }

  const parsed = parseLocalisation(document.getText());
  const duplicates = parsed.duplicates.find(item => item.key === key);
  if (duplicates) {
    throw new BridgeError('duplicate_key', `本地译文中有重复键 ${key}，拒绝猜测使用哪一条`, 409, {
      key,
      lines: duplicates.lines,
      fileName: path.basename(document.fileName || chosen.absolutePath)
    });
  }
  const entry = parsed.entries.get(key);
  if (!entry) {
    throw new BridgeError('key_not_found', `目标文件 ${chosen.mappedBase} 中未找到此键`, 404, {
      key,
      fileName: path.basename(document.fileName || chosen.absolutePath),
      entryCount: parsed.entries.size
    });
  }
  if (entry.value.length === 0) {
    throw new BridgeError('empty_translation', `目标文件中的 ${key} 译文为空，未填入`, 422, {
      key,
      line: entry.line,
      fileName: path.basename(document.fileName || chosen.absolutePath)
    });
  }

  return {
    key,
    value: entry.value,
    line: entry.line,
    document: {
      fileName: path.basename(document.fileName || chosen.absolutePath),
      relativePath: chosen.relativePath,
      isDirty: Boolean(document.isDirty),
      version: document.version
    },
    mapping: {
      webFilePath: chosen.webFilePath,
      webBase: chosen.webBase,
      mappedBase: chosen.mappedBase
    }
  };
}

function describeError(error) {
  return error instanceof BridgeError ? `${error.code}: ${error.message}` : String(error?.stack || error);
}

function buildHandlers() {
  return {
    async health() {
      const root = rootSetting();
      return {
        workspaceTrusted: Boolean(vscode.workspace.isTrusted),
        rootConfigured: Boolean(root),
        rootName: root ? (path.basename(root) || root) : null
      };
    },
    resolveEntry: async args => {
      try {
        return await resolveEntry(args);
      } catch (error) {
        log(`查词失败（${args.key}）：${describeError(error)}`);
        throw error;
      }
    },
    selectRoot: async () => {
      try {
        return await chooseRoot();
      } catch (error) {
        log(`选择目录失败：${describeError(error)}`);
        throw error;
      }
    },
    listDirectory: async ({ path: inputPath }) => {
      requireTrusted();
      const workspaceRoots = (vscode.workspace.workspaceFolders || []).map(folder => ({
        name: folder.name,
        path: folder.uri.fsPath
      }));
      return readDirectory(inputPath, {
        configuredRoot: rootSetting() || '',
        workspaceRoots
      });
    },
    setRoot: async ({ path: inputPath }) => {
      try {
        return await setRootPath(inputPath);
      } catch (error) {
        log(`设置目录失败：${describeError(error)}`);
        throw error;
      }
    }
  };
}

async function tryStartBridge({ isRetry = false } = {}) {
  if (!runtimeConfig || bridge || startingBridge) return;
  startingBridge = true;
  const previousState = bridgeState;
  const candidate = createBridgeServer({
    token: runtimeConfig.token,
    extensionOrigin: runtimeConfig.extensionOrigin,
    port: runtimeConfig.port,
    host: runtimeConfig.host,
    version: runtimeConfig.version,
    protocolVersion: runtimeConfig.protocolVersion,
    minProtocolVersion: runtimeConfig.minProtocolVersion,
    handlers: buildHandlers()
  });

  try {
    await candidate.start();
    bridge = candidate;
    bridgeState = 'primary';
    bridgeMessage = '';
    stopStandbyWatchdog();
    log(
      previousState === 'standby'
        ? `备援窗口已接管本地桥接：${endpointLabel()}`
        : `本地桥接已启动：${endpointLabel()}`
    );
    if (runtimeConfig.created && !isRetry) {
      log(`已生成本机运行时配置：${runtimeConfig.localConfigPath}`);
    }
    log(`当前译文根目录：${rootSetting() || '（尚未选择）'}`);
    updateStatusBar();
  } catch (error) {
    if (error && error.code === 'EADDRINUSE') {
      const probe = await probeExistingBridge({
        host: runtimeConfig.host,
        port: runtimeConfig.port,
        token: runtimeConfig.token,
        timeoutMs: 1500
      });
      if (probe.status === 'sibling_bridge') {
        bridgeState = 'standby';
        bridgeMessage = `另一 VS Code 窗口已在 ${endpointLabel()} 提供桥接。`;
        if (previousState !== 'standby') {
          log(`检测到另一 VS Code 窗口已在 ${endpointLabel()} 运行桥接，当前窗口进入备援模式`);
        }
        updateStatusBar();
        startStandbyWatchdog();
        return;
      }
      stopStandbyWatchdog();
      bridgeState = 'conflict';
      bridgeMessage = `端口 ${runtimeConfig.host}:${runtimeConfig.port} 已被其他程序占用（${probe.reason || '无法识别为本桥接服务'}）。请在 VS Code 设置 paratranzAutofill.bridgePort 或 ${runtimeConfig.localConfigPath} 中修改端口后重载窗口。`;
      log(`桥接端口冲突：${bridgeMessage}`);
      updateStatusBar();
      if (previousState !== 'conflict' || !isRetry) {
        vscode.window.showWarningMessage(`ParaTranz自动装弹机：${bridgeMessage}`);
      }
      return;
    }
    stopStandbyWatchdog();
    bridgeState = 'error';
    bridgeMessage = error?.message || String(error);
    log(`桥接启动失败：${error?.code || ''} ${bridgeMessage}`);
    updateStatusBar();
    if (previousState !== 'error' || !isRetry) {
      vscode.window.showWarningMessage(`ParaTranz自动装弹机 2.0 桥接启动失败：${bridgeMessage}`);
    }
  } finally {
    startingBridge = false;
  }
}

async function activate(context) {
  output = vscode.window.createOutputChannel('ParaTranz自动装弹机 2.0 桥接');
  context.subscriptions.push(output);

  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  context.subscriptions.push(statusBarItem);
  statusBarItem.name = 'ParaTranz自动装弹机 2.0 桥接';
  statusBarItem.show();

  context.subscriptions.push(
    vscode.commands.registerCommand('paratranzAutofill.showLog', () => output.show(true)),
    vscode.commands.registerCommand('paratranzAutofill.chooseRoot', async () => {
      try {
        const result = await chooseRoot();
        if (!result.cancelled) vscode.window.showInformationMessage(`ParaTranz 译文根目录已设为：${result.root}`);
      } catch (error) {
        if (error?.code === 'workspace_untrusted') {
          const action = await vscode.window.showWarningMessage(error.message, '管理信任');
          if (action) await vscode.commands.executeCommand('workbench.trust.manage');
        } else {
          vscode.window.showErrorMessage(describeError(error));
        }
      }
    }),
    vscode.commands.registerCommand('paratranzAutofill.clearRoot', async () => {
      await vscode.workspace.getConfiguration('paratranzAutofill').update('translationRoot', '', vscode.ConfigurationTarget.Global);
      fileIndex = { root: '', files: null, at: 0 };
      log('已清除译文根目录');
      updateStatusBar();
    }),
    vscode.commands.registerCommand('paratranzAutofill.copyPairingConfig', async () => {
      try {
        const overridePort = configuredPortOverride();
        const cfg = runtimeConfig || config.loadRuntimeConfig(overridePort ? { port: overridePort } : {});
        const payload = config.buildPairingPayload(cfg.localConfig, {
          vscodeHost: cfg.host,
          vscodePort: cfg.port,
          vscodeToken: cfg.token
        });
        await vscode.env.clipboard.writeText(JSON.stringify(payload, null, 2));
        log('已复制本机配对配置到剪贴板');
        vscode.window.showInformationMessage('已复制本机配对配置 JSON，请粘贴到 ParaTranz 面板的“本机配对”中。');
      } catch (error) {
        vscode.window.showErrorMessage(`复制本机配对配置失败：${describeError(error)}`);
      }
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      log('VS Code 工作区已获得信任');
      updateStatusBar();
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('paratranzAutofill.translationRoot')) {
        fileIndex = { root: '', files: null, at: 0 };
        updateStatusBar();
      }
      if (event.affectsConfiguration('paratranzAutofill.bridgePort')) {
        log('检测到 bridgePort 配置变化，请重新加载 VS Code 窗口使其生效');
        vscode.window.showInformationMessage('ParaTranz 桥接端口配置已更改，请重新加载 VS Code 窗口使其生效。');
      }
    })
  );

  try {
    const overridePort = configuredPortOverride();
    runtimeConfig = config.loadRuntimeConfig(overridePort ? { port: overridePort } : {});
  } catch (error) {
    bridgeState = 'error';
    bridgeMessage = error?.message || String(error);
    log(`读取本机运行时配置失败：${bridgeMessage}`);
    updateStatusBar();
    vscode.window.showWarningMessage(`ParaTranz自动装弹机 2.0 无法加载本机配置：${bridgeMessage}`);
    return;
  }

  await tryStartBridge();
}

async function deactivate() {
  stopStandbyWatchdog();
  if (bridge) {
    await bridge.stop();
    bridge = null;
  }
  statusBarItem?.dispose();
  statusBarItem = null;
  runtimeConfig = null;
  bridgeState = 'starting';
  bridgeMessage = '';
  startingBridge = false;
}

module.exports = { activate, deactivate };
