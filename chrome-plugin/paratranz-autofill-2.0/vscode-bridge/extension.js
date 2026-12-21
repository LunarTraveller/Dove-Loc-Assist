'use strict';

const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const config = require('./src/config');
const { createBridgeServer, BridgeError } = require('./src/bridge-server');
const { parseLocalisation } = require('./src/loc-parser');
const { scanLocalisationFiles, chooseLocalFile } = require('./src/file-resolver');

let bridge = null;
let output = null;
let statusBarItem = null;
let selectionInProgress = null;
let fileIndex = { root: '', files: null, at: 0 };

function log(message) {
  output?.appendLine(`[${new Date().toLocaleTimeString()}] ${message}`);
}

function rootSetting() {
  return String(vscode.workspace.getConfiguration('paratranzAutofill').get('translationRoot') || '').trim();
}

function requireTrusted() {
  if (!vscode.workspace.isTrusted) {
    throw new BridgeError('workspace_untrusted', 'VS Code 当前工作区未受信任，请先在工作区信任提示或“管理信任”中信任它', 409);
  }
}

function updateStatusBar(warning = false) {
  if (!statusBarItem) return;
  const root = rootSetting();
  if (!vscode.workspace.isTrusted) {
    statusBarItem.text = '$(warning) ParaTranz 2.0：工作区未受信任';
    statusBarItem.tooltip = '信任此工作区后，ParaTranz 自动填入 2.0 才能读取本地译文。点击查看日志。';
    statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    return;
  }
  if (!root) {
    statusBarItem.text = '$(warning) ParaTranz 2.0：尚未选择译文目录';
    statusBarItem.tooltip = '运行“ParaTranz 自动填入 2.0：选择译文根目录”，或在 ParaTranz 页面点击“选择目录”。点击查看日志。';
    statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    return;
  }
  statusBarItem.text = warning ? '$(warning) ParaTranz 2.0：桥接异常' : '$(lock) ParaTranz 2.0：桥接就绪';
  statusBarItem.tooltip = `译文根目录：${root}\n本地桥接：http://${config.HOST}:${config.PORT}\n点击查看日志。`;
  statusBarItem.backgroundColor = warning ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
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
    const selected = path.resolve(picked[0].fsPath);
    try {
      const stat = await fs.promises.stat(selected);
      if (!stat.isDirectory()) throw new Error('not a directory');
    } catch {
      throw new BridgeError('root_not_readable', '选择的目录不存在或不是文件夹', 400);
    }
    await vscode.workspace.getConfiguration('paratranzAutofill').update(
      'translationRoot',
      selected,
      vscode.ConfigurationTarget.Global
    );
    fileIndex = { root: '', files: null, at: 0 };
    log(`已设置译文根目录：${selected}`);
    updateStatusBar();
    return { cancelled: false, root: selected, rootName: path.basename(selected) };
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
      throw new BridgeError(error.code || 'resolve_failed', error.message || '查找译文失败', 409, error.details);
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

async function activate(context) {
  output = vscode.window.createOutputChannel('ParaTranz 自动填入 2.0 桥接');
  context.subscriptions.push(output);

  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  context.subscriptions.push(statusBarItem);
  statusBarItem.name = 'ParaTranz 自动填入 2.0 桥接';
  statusBarItem.command = 'paratranzAutofill.showLog';
  updateStatusBar();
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
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      log('VS Code 工作区已获得信任');
      updateStatusBar();
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('paratranzAutofill.translationRoot')) {
        fileIndex = { root: '', files: null, at: 0 };
        updateStatusBar();
      }
    })
  );

  bridge = createBridgeServer({
    token: config.TOKEN,
    extensionOrigin: config.EXTENSION_ORIGIN,
    port: config.PORT,
    host: config.HOST,
    version: config.VERSION,
    handlers: {
      async health() {
        const root = rootSetting();
        return {
          workspaceTrusted: Boolean(vscode.workspace.isTrusted),
          rootConfigured: Boolean(root),
          rootName: root ? path.basename(root) : null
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
      }
    }
  });

  try {
    await bridge.start();
    log(`本地桥接已启动：http://${config.HOST}:${config.PORT}`);
    log(`当前译文根目录：${rootSetting() || '（尚未选择）'}`);
    updateStatusBar();
  } catch (error) {
    log(`桥接启动失败：${error.code || ''} ${error.message || error}`);
    bridge = null;
    updateStatusBar(true);
    vscode.window.showWarningMessage(`ParaTranz 自动填入 2.0 桥接启动失败：${error.message || error}`);
  }
}

async function deactivate() {
  if (bridge) {
    await bridge.stop();
    bridge = null;
  }
  statusBarItem?.dispose();
  statusBarItem = null;
}

module.exports = { activate, deactivate };
