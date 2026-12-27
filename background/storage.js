(function initStorage(root) {
  'use strict';

  // Local mirrors and diagnostics must not interrupt tab handling. Logging a
  // failed write here would itself attempt another local storage write.
  root.AutoPip.tryLocalWrite = async (write) => {
    try {
      await write(chrome.storage.local);
    } catch {
      // The extension context may close or storage may reject the request.
    }
  };
})(globalThis);
