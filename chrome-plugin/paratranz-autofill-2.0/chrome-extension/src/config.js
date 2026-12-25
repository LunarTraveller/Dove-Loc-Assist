(function attachConfig(root) {
  'use strict';
  const value = {
    productName: 'ParaTranz-autofill-2.0',
    version: '2.1.0',
    protocolVersion: 2,
    minProtocolVersion: 2,
    vscode: { base: 'http://127.0.0.1:17654', token: '' },
    dsh: { base: 'http://127.0.0.1:17655', token: '' }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = value;
  if (root) {
    root.PTA2 = root.PTA2 || {};
    root.PTA2.config = value;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
