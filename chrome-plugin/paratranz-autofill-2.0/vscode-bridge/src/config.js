'use strict';

const fs = require('fs');
const path = require('path');

// Installed VSIX layout:  extension/src/../shared/config.json
// Source development:     vscode-bridge/src/../../shared/config.json
const candidates = [
  path.join(__dirname, '..', 'shared', 'config.json'),
  path.join(__dirname, '..', '..', 'shared', 'config.json')
];
const sharedFile = candidates.find(candidate => fs.existsSync(candidate));
if (!sharedFile) {
  throw new Error('ParaTranz-autofill-2.0: shared/config.json missing from both installed and source layouts');
}
const shared = JSON.parse(fs.readFileSync(sharedFile, 'utf8'));

module.exports = Object.freeze({
  HOST: shared.vscodeBridge.host,
  PORT: shared.vscodeBridge.port,
  TOKEN: shared.vscodeBridge.token,
  EXTENSION_ORIGIN: shared.chromeExtension.origin,
  VERSION: shared.version
});
