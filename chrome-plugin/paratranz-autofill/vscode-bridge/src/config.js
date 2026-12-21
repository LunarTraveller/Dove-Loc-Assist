'use strict';

// These three values are also present in chrome-extension/.
// The token authenticates the loopback-only bridge; the extension id is pinned
// by the public "key" in chrome-extension/manifest.json.
module.exports = Object.freeze({
  HOST: '127.0.0.1',
  PORT: 17653,
  EXTENSION_ID: 'kbajpnhpgplcflaafechjnghgfppjjjo',
  TOKEN: 'dfe6016e6214d70c533a2268d0afbd68d206da35728052be',
  EXTENSION_ORIGIN: 'chrome-extension://kbajpnhpgplcflaafechjnghgfppjjjo'
});
