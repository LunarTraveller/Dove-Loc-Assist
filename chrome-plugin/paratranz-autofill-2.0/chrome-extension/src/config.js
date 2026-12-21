(function attachConfig(root) {
  'use strict';
  const value = {
    productName: 'ParaTranz-autofill-2.0',
    version: '2.0.0',
    vscode: { base: 'http://127.0.0.1:17654', token: 'e119814f68b5f7e39be535140fc39b4795330354ed2294e1' },
    dsh: { base: 'http://127.0.0.1:17655', token: '717b04cce557f961daa08b337e80507365e8d59f5006f928' }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = value;
  if (root) {
    root.PTA2 = root.PTA2 || {};
    root.PTA2.config = value;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
