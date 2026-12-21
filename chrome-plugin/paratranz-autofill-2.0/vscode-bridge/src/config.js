'use strict';

const fs = require('fs');
const path = require('path');

// In source this is vscode-bridge/src/../../shared/config.json. In the VSIX
// the same relative path is extension/src/../../shared/config.json.
const shared = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'shared', 'config.json'), 'utf8'));

module.exports = Object.freeze({
  HOST: shared.vscodeBridge.host,
  PORT: shared.vscodeBridge.port,
  TOKEN: shared.vscodeBridge.token,
  EXTENSION_ORIGIN: shared.chromeExtension.origin,
  VERSION: shared.version
});
