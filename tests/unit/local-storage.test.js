'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
for (const mode of ['success', 'throw', 'reject']) {
  test(`local mirror and diagnostics stay best-effort on ${mode}`, async () => {
    const writes = [];
    const record = (value) => {
      writes.push(value);
      if (mode === 'throw') throw new Error('storage unavailable');
      if (mode === 'reject') return Promise.reject(new Error('write rejected'));
      return Promise.resolve();
    };
    const context = vm.createContext({
      chrome: {
        storage: { local: {
          set: record,
          remove: record,
          get: (_keys, callback) => queueMicrotask(() => callback({ autoPipDebugEnabled: true }))
        } },
        action: { setBadgeText() {}, setTitle() {}, setBadgeBackgroundColor() {} }
      }
    });
    const entry = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
    for (const [, file] of entry.matchAll(/'(.\/background\/[^']+\.js)'/g)) {
      vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
    }
    const app = context.AutoPip;
    let applied = 0;
    app.tabSwitch = {
      applyBlocklistToOpenTabs() { applied++; },
      cleanupAutoPipOnAllTabs() {},
      setTargetTab() {}
    };
    app.settings.applyAutoPipOnTabSwitchSetting(false, { mirrorLocal: true });
    app.settings.handleStorageChanged({ autoPipSiteBlocklist: { newValue: ['one.test'] } }, 'sync');
    app.messages.handleMessage({ type: 'auto_pip_blocklist_updated', blocklist: ['two.test'] });
    app.debug.setNativeAutoPipBlocker({ id: 1, url: 'https://one.test/' });
    app.debug.clearNativeAutoPipBlocker(1);
    assert.equal(app.state.autoPipOnTabSwitch, false);
    assert.deepEqual([...app.state.autoPipSiteBlocklist], ['two.test']);
    assert.equal(applied, 2);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(writes.some(value => value.autoPipOnTabSwitch === false));
    assert.equal(writes.filter(value => value.autoPipSiteBlocklist).length, 2);
    assert.equal(writes.filter(Array.isArray).length, 2);
    assert.ok(writes.some(value => value.autoPipLatestBlocker));
    assert.ok(writes.some(value => value.autoPipDebugLog));
  });
}

function debugHarness() {
  const reads = [];
  const writes = [];
  const listeners = [];
  const context = vm.createContext({ chrome: {
    runtime: {},
    storage: {
      onChanged: { addListener: listener => listeners.push(listener) },
      local: {
        get: (_, callback) => reads.push(callback),
        set: value => writes.push(value)
      }
    }
  } });
  for (const name of ['constants', 'url-rules', 'storage', 'debug']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'background', name + '.js'), 'utf8'), context);
  }
  return {
    reads, writes,
    log: () => context.AutoPip.debug.debugLog('fixture', 'check'),
    toggle(newValue, area = 'local') {
      for (const listener of listeners) listener({ autoPipDebugEnabled: { newValue } }, area);
    }
  };
}

test('disabled logging skips storage until a local opt-in', () => {
  const h = debugHarness();
  h.log();
  h.reads.shift()({});
  h.toggle(true, 'sync');
  for (let i = 0; i < 100; i++) h.log();
  assert.equal(h.reads.length, 0);
  h.toggle(true);
  h.log();
  h.reads.shift()({ autoPipDebugEnabled: true });
  assert.equal(h.writes.length, 1);
  h.toggle(undefined);
  h.log();
  assert.equal(h.reads.length, 0);
});

test('a late read cannot override opt-in or restore a cleared log', () => {
  const h = debugHarness();
  h.log();
  h.toggle(true);
  h.reads.shift()({ autoPipDebugEnabled: false });
  h.log();
  assert.equal(h.reads.length, 1);
  h.toggle(false);
  h.toggle(true);
  h.reads.shift()({ autoPipDebugEnabled: true });
  assert.equal(h.writes.length, 0);
  h.log();
  h.reads.shift()({ autoPipDebugEnabled: true });
  assert.equal(h.writes.length, 1);
});

test('a failed lookup does not cache a disabled setting', () => {
  const h = debugHarness();
  h.log();
  h.reads.shift()(undefined);
  h.log();
  h.reads.shift()({ autoPipDebugEnabled: true });
  assert.equal(h.writes.length, 1);
});
