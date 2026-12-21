'use strict';

const path = require('path');
const vscode = require('vscode');
const config = require('./src/config');
const { createBridgeServer } = require('./src/bridge-server');

let bridge = null;
let output = null;
let statusBarItem = null;

/**
 * Return a snapshot of the text the user currently has open in VS Code.
 * TextDocument.getText() reads the live editor buffer, including unsaved edits.
 */
function getActiveDocument() {
  let editor = vscode.window.activeTextEditor;

  if (!editor) {
    editor = vscode.window.visibleTextEditors.find((candidate) =>
      candidate.document.uri.scheme === 'file' || candidate.document.uri.scheme === 'untitled'
    );
  }
  if (!editor) return null;

  const document = editor.document;
  return {
    text: document.getText(),
    fileName: path.basename(document.fileName || document.uri.path || '未命名'),
    isDirty: document.isDirty,
    version: document.version
  };
}

function setStatus(text, tooltip, warning = false) {
  if (!statusBarItem) return;
  statusBarItem.text = text;
  statusBarItem.tooltip = tooltip;
  statusBarItem.backgroundColor = warning
    ? new vscode.ThemeColor('statusBarItem.warningBackground')
    : undefined;
}

function log(message) {
  output?.appendLine(`[${new Date().toLocaleTimeString()}] ${message}`);
}

async function activate(context) {
  output = vscode.window.createOutputChannel('ParaTranz 自动填入桥接');
  context.subscriptions.push(output);

  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  context.subscriptions.push(statusBarItem);
  statusBarItem.name = 'ParaTranz 自动填入桥接';
  statusBarItem.command = 'paratranz-autofill.showLog';
  statusBarItem.show();

  bridge = createBridgeServer({
    token: config.TOKEN,
    extensionOrigin: config.EXTENSION_ORIGIN,
    port: config.PORT,
    host: config.HOST,
    getActiveDocument
  });

  try {
    await bridge.start();
    log(`本地只读桥接已启动：http://${config.HOST}:${config.PORT}`);
    setStatus(
      '$(lock) ParaTranz 自动填入：桥接就绪',
      `ParaTranz 自动填入的本地只读桥接正在 127.0.0.1:${config.PORT} 运行。\n点击查看日志。\n读取当前编辑器缓冲区，包含未保存的修改；不会修改或保存文件。`
    );
  } catch (error) {
    log(`桥接启动失败：${error.code || ''} ${error.message || error}`);
    setStatus(
      '$(warning) ParaTranz 自动填入：桥接启动失败',
      `本地端口 ${config.PORT} 启动失败（${error.code || error.message}）。\n点击打开“ParaTranz 自动填入桥接”输出面板。`,
      true
    );
    bridge = null;
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('paratranz-autofill.showLog', () => output.show(true))
  );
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
